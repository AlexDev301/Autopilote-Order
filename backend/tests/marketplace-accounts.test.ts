import { beforeEach, describe, expect, it } from "vitest";
import { HAS_TEST_DB } from "./setup";
const { prisma } = await import("@/lib/prisma");
const g = await import("@/modules/marketplaces/groups");
const m = await import("@/modules/marketplaces/accounts");
const { getCatalog } = await import("@/modules/crm/sites");
const { notificationKind } =
  await import("@/modules/telegram/notification-kinds");
const dto = m.form.parse({
  name: "Кабинет",
  runnerId: 1,
  siteKey: null,
  enabled: true,
  intervalMin: 15,
  threshold: 100,
  login: "demo-user",
  password: "secret-for-test",
  template: {
    loginUrl: "https://shop.example.org/login",
    loginSelector: "#login",
    passwordSelector: "#pw",
    submitSelector: "button",
    successSelector: ".profile",
    balanceUrl: "https://shop.example.org/account",
    balanceSelector: ".amount",
  },
});
it("strict signed amounts and no guessed zero", () => {
  for (const [text, expected] of Object.entries({
    "Мій баланс: −1 234,50 грн": -1234.5,
    "1,234.50 ₴": 1234.5,
    "1.234,50": 1234.5,
    "0 грн": 0,
    "-0.01": -0.01,
    "+100": 100,
  }))
    expect(m.amount(text)).toBe(expected);
  for (const text of [
    "",
    "N/A",
    "загрузка",
    "1,234",
    "21 грн 24 грн",
    "1.0.0",
    "1 20",
    "1000000000000",
    "1e4",
  ])
    expect(m.amount(text)).toBeNull();
  expect(
    m.templateSchema.safeParse({
      ...dto.template,
      loginUrl: "http://localhost",
    }).success,
  ).toBe(false);
  expect(
    m.templateSchema.safeParse({
      ...dto.template,
      balanceUrl: "https://127.0.0.1",
    }).success,
  ).toBe(false);
});
describe.skipIf(!HAS_TEST_DB)("Независимая очередь маркетплейсов", () => {
  beforeEach(async () => {
    await prisma.$executeRawUnsafe(
      "TRUNCATE marketplace_accounts, marketplace_groups, tickets, api_keys, app_settings RESTART IDENTITY CASCADE",
    );
    await prisma.apiKey.create({
      data: {
        name: "Worker",
        prefix: "ao_test0001",
        keyHash: "test",
        scopes: [...m.scopes],
      },
    });
  });
  it("keeps active claims, templates and history intact when grouping accounts", async () => {
    const first = await m.save(null, dto);
    const second = await m.save(null, { ...dto, name: "Тест" });
    const pending = await m.claim(1);
    const previous = await prisma.marketplaceAccount.findMany({
      orderBy: { id: "asc" },
    });
    const group = await g.saveGroup(
      g.createGroup.parse({
        name: "  Prom  ua  ",
        addIds: [first.id, second.id],
      }),
    );
    expect(group.name).toBe("Prom ua");
    const list = await m.list();
    expect(list.groups).toEqual([group]);
    expect(list.items.map((a) => a.groupId)).toEqual([group.id, group.id]);
    expect(
      await prisma.marketplaceAccount.findMany({ orderBy: { id: "asc" } }),
    ).toEqual(previous.map((a) => ({ ...a, groupId: group.id })));
    await expect(
      g.saveGroup(g.createGroup.parse({ name: "PROM ua" })),
    ).rejects.toThrow(/уже есть/);
    await g.saveGroup(
      g.editGroup.parse({
        name: "Prom",
        previousName: group.name,
        removeIds: [second.id],
      }),
      group.id,
    );
    await m.report(1, pending!.id, { token: pending!.token, value: "-15 грн" });
    expect((await prisma.ticket.findFirstOrThrow()).title).toContain(
      "Prom · Кабинет",
    );
    const rows = await prisma.marketplaceAccount.findMany({
      orderBy: { id: "asc" },
    });
    expect(rows[1]!.groupId).toBeNull();
    await expect(g.removeGroup(group.id, group.name)).rejects.toThrow();
    await g.removeGroup(group.id, "Prom");
    expect(
      await prisma.marketplaceAccount.findMany({ orderBy: { id: "asc" } }),
    ).toEqual(rows.map((a) => ({ ...a, groupId: null })));
  });
  it("handles an optional group in account settings without losing an in-flight check", async () => {
    const a = await g.saveGroup({ name: "Prom", addIds: [] });
    const b = await g.saveGroup({ name: "Rozetka", addIds: [] });
    const row = await m.save(null, { ...dto, groupId: a.id });
    const pending = await m.claim(1);
    const config = {
      ...dto,
      revision: row.revision,
      login: undefined,
      password: undefined,
      template: undefined,
      previousGroupId: a.id,
    };
    await expect(
      m.save(row.id, { ...config, groupId: 99999 }),
    ).rejects.toThrow();
    const changed = await m.save(row.id, { ...config, groupId: b.id });
    expect(changed.groupId).toBe(b.id);
    await m.report(1, row.id, { token: pending!.token, error: "LOGIN" });
    expect((await prisma.ticket.findFirstOrThrow()).title).toContain(
      "Rozetka · Кабинет",
    );
    await m.save(row.id, {
      ...config,
      previousGroupId: b.id,
      revision: changed.revision,
      groupId: null,
    });
    expect((await m.list()).items[0]!.groupId).toBeNull();
    expect((await m.list()).items[0]!.history).toHaveLength(1);
  });
  it("rolls back a stale batch and rejects stale account edits", async () => {
    const a = await m.save(null, dto);
    const b = await m.save(null, dto);
    const group = await g.saveGroup({ name: "Prom", addIds: [b.id] });
    await expect(
      g.saveGroup({ name: "Other", addIds: [a.id, b.id] }),
    ).rejects.toThrow();
    expect((await m.list()).groups).toEqual([group]);
    expect((await m.list()).items[0]!.groupId).toBeNull();
    await expect(
      m.save(b.id, {
        ...dto,
        previousGroupId: null,
        revision: b.revision,
        groupId: null,
      }),
    ).rejects.toThrow();
    expect(g.createGroup.safeParse({ name: "   " }).success).toBe(false);
    expect(
      g.editGroup.safeParse({
        name: "Test",
        previousName: "Prom",
        addIds: [a.id],
        removeIds: [a.id],
      }).success,
    ).toBe(false);
  });
  async function setupBonus(extra: Partial<typeof dto> = {}) {
    const a = await m.save(null, {
      ...dto,
      bonusEnabled: true,
      bonusThreshold: 100,
      ...extra,
    });
    const { scenario } = await import("@/modules/marketplaces/templates");
    const old = (await m.getScenario(a.id)).versions[0]!.dto;
    await expect(
      m.setScenario(a.id, { revision: a.revision, template: old }),
    ).rejects.toThrow(/bonusBalance/);
    old.forms[1]!.steps.push({
      ...old.forms[1]!.steps[0]!,
      fieldKey: "bonusBalance",
      selector: "#points",
    });
    await m.setScenario(a.id, {
      revision: a.revision,
      template: scenario.parse(old),
    });
    expect(await m.claim(1, true)).toBeNull();
  }
  async function pair(value: string, bonus?: string) {
    await m.requestCheck(1);
    const job = await m.claim(1, true, true);
    expect(job?.bonusEnabled).toBe(true);
    return m.report(
      1,
      1,
      m.resultSchema.parse({ token: job!.token, value, bonus }),
    );
  }
  async function kinds() {
    return (await prisma.ticket.findMany({ orderBy: { id: "asc" } })).map((t) =>
      notificationKind(t),
    );
  }
  it("gates an existing negative balance at the inclusive points threshold and rearms after replenishment", async () => {
    await setupBonus();
    await pair("-50", "150 балів");
    expect(await kinds()).toEqual([]);
    await pair("-50", "100");
    await pair("-50", "99");
    expect(await kinds()).toEqual(["marketNegative", "marketBonusLow"]);
    await pair("-50", "0 баллов");
    await pair("-50", "0");
    expect(await kinds()).toEqual([
      "marketNegative",
      "marketBonusLow",
      "marketBonusEmpty",
    ]);
    expect((await prisma.ticket.findFirstOrThrow()).massage).toContain(
      "-50.00 грн",
    );
    await pair("-50", "120");
    expect(
      await prisma.ticket.count({ where: { status: { not: "CLOSE" } } }),
    ).toBe(0);
    await pair("-50", "99");
    expect((await kinds()).slice(3)).toEqual([
      "marketNegative",
      "marketBonusLow",
    ]);
  });
  it("never reads a missing or ambiguous point amount as zero or a cached allowance", async () => {
    await setupBonus();
    await pair("300", "125");
    expect(await pair("-60")).toMatchObject({ read: true, bonusRead: false });
    await pair("-61", "20 балів 80 балів");
    const a = (await m.list()).items[0]!;
    expect(a.bonusBalance?.toNumber()).toBe(125);
    expect(a.balance?.toNumber()).toBe(-61);
    expect(a.error).toContain("bonusBalance");
    expect(Array.isArray(a.history) && a.history[0]).toMatchObject({
      value: -61,
      bonus: null,
    });
    expect(await kinds()).toEqual(["marketError"]);
    await pair("-60", "0");
    expect(await kinds()).toEqual([
      "marketError",
      "marketNegative",
      "marketBonusEmpty",
    ]);
    expect((await m.list()).items[0]!.error).toBeNull();
  });
  it("separates main and bonus alerts and clears the bonus state when disabled", async () => {
    await setupBonus({ bonusGate: "EMPTY", bonusNotifyEmpty: false });
    await pair("200", "70");
    await pair("-80", "30");
    expect(await kinds()).toEqual(["marketBonusLow"]);
    await pair("-80", "0");
    expect(await kinds()).toEqual(["marketBonusLow", "marketNegative"]);
    const old = (await m.list()).items[0]!;
    const a = await m.save(1, {
      ...dto,
      bonusEnabled: false,
      revision: old.revision,
      login: undefined,
      password: undefined,
      template: undefined,
    });
    expect(a.history).toEqual(old.history);
    expect(a.bonusBalance).toBeNull();
    const job = await m.claim(1, true);
    expect(job?.bonusEnabled).toBeUndefined();
    await m.report(1, 1, { token: job!.token, value: "50", bonus: "0" });
    expect(await kinds()).toEqual(["marketBonusLow", "marketNegative"]);
    expect((await m.list()).items[0]!.bonusBalance).toBeNull();
  });
  it("supports independent minus and zero-only bonus alerts", async () => {
    await setupBonus({ bonusGate: "ALWAYS", bonusThreshold: null });
    await pair("-80", "500");
    expect(await kinds()).toEqual(["marketNegative"]);
    await pair("200", "0");
    expect(await kinds()).toEqual(["marketNegative", "marketBonusEmpty"]);
  });
  async function check(value: string) {
    await m.requestCheck(1);
    const job = await m.claim(1);
    return m.report(1, 1, { value, token: job!.token });
  }
  it("links CRM optionally, encrypts, hides credentials and assigns one lease", async () => {
    const { field } = await getCatalog();
    await prisma.appSetting.create({
      data: {
        key: "crm:sites:" + field,
        value: {
          field,
          version: null,
          sites: [{ id: "9", name: "shop", active: true, marketplace: "Prom" }],
        },
      },
    });
    const siteKey = (await m.list()).sites[0]!.value;
    const row = await m.save(null, { ...dto, siteKey });
    expect(row.siteKey).toBe(siteKey);
    expect(JSON.stringify(await m.list())).not.toContain(dto.login);
    expect(
      JSON.stringify(await prisma.marketplaceAccount.findFirst()),
    ).not.toContain(dto.password);
    expect(await m.claim(2)).toBeNull();
    const jobs = (await Promise.all([m.claim(1), m.claim(1)])).filter(
      (x) => !!x,
    );
    expect(jobs).toHaveLength(1);
    const { token, password } = jobs[0]!;
    expect(password).toBe(dto.password);
    await expect(m.report(2, 1, { token, value: "2" })).rejects.toThrow();
    await expect(
      m.report(1, 1, { token: "wrong", value: "2" }),
    ).rejects.toThrow();
    await m.report(1, 1, { token, value: "240" });
    await expect(m.report(1, 1, { token, value: "2" })).rejects.toThrow();
    expect(await m.claim(1)).toBeNull();
  });
  it("expires abandoned checks and rejects stale results after edits or disabling", async () => {
    const row = await m.save(null, dto);
    const a = await m.claim(1);
    await prisma.marketplaceAccount.update({
      where: { id: 1 },
      data: { leaseUntil: new Date(0) },
    });
    const b = await m.claim(1);
    expect(a!.token).not.toBe(b!.token);
    await expect(
      m.report(1, 1, { token: a!.token, value: "2" }),
    ).rejects.toThrow();
    const edit = {
      ...dto,
      login: undefined,
      password: undefined,
      revision: row.revision,
    };
    await expect(
      m.save(1, {
        ...edit,
        template: { ...dto.template, loginUrl: "https://other.example.org" },
      }),
    ).rejects.toThrow();
    const off = await m.save(1, { ...edit, enabled: false });
    await expect(
      m.report(1, 1, { token: b!.token, value: "0" }),
    ).rejects.toThrow();
    expect(await m.claim(1)).toBeNull();
    await expect(m.requestCheck(1)).rejects.toThrow();
    await expect(m.remove(1, row.revision)).rejects.toThrow();
    await m.remove(1, off.revision);
    expect((await m.list()).items).toEqual([]);
  });
  it("warns on equality, escalation and recovery, preserves last value on errors", async () => {
    await m.save(null, dto);
    for (const value of ["150", "100", "90", "-2", "-5", "?", "?"])
      await check(value);
    const row = (await m.list()).items[0]!;
    expect(row.balance?.toNumber()).toBe(-5);
    expect(row.error).toBeTruthy();
    expect(row.history).toHaveLength(7);
    for (const value of ["-3", "10", "101", "90"]) await check(value);
    const alerts = await prisma.ticket.findMany({ orderBy: { id: "asc" } });
    expect(alerts.map((t) => notificationKind(t))).toEqual([
      "marketLow",
      "marketNegative",
      "marketError",
      "marketLow",
    ]);
    expect(alerts[1]!.severity).toBe("CRITICAL");
    expect(alerts.filter((t) => t.status !== "CLOSE")).toHaveLength(1);
  });
  it("empty threshold only warns below zero", async () => {
    await m.save(null, { ...dto, threshold: null });
    await check("0");
    expect(await prisma.ticket.count()).toBe(0);
    await check("-0,01");
    expect(await prisma.ticket.count()).toBe(1);
  });
  it("does not lease incomplete accounts, validates and versions each independent scenario", async () => {
    const { saveScenario } = await import("@/modules/marketplaces/templates");
    const blank = await m.save(null, { ...dto, template: undefined });
    expect(blank.templateVersion).toBe(0);
    await expect(m.requestCheck(1)).rejects.toThrow();
    expect(await m.claim(1, true)).toBeNull();
    const raw = {
      revision: blank.revision,
      template: {
        forms: [
          {
            name: "Кабинет",
            pageType: "OTHER",
            urlPattern: "https://shop.example.org/account",
            steps: [
              {
                name: "Баланс",
                action: "READ",
                selector: "#amount",
                options: { var: "balance" },
              },
            ],
          },
        ],
        popups: [
          {
            name: "Уведомление",
            selector: ".dialog",
            closeKey: "Escape",
            appearTimeoutMs: 1000,
          },
        ],
      },
    };
    const save = saveScenario.parse(raw);
    const result = await m.setScenario(1, save);
    expect(result.versions[0]?.version).toBe(1);
    expect(await m.claim(1)).toBeNull();
    const job = await m.claim(1, true);
    expect(job).toMatchObject({
      scenario: { popups: [{ closeKey: "Escape" }] },
    });
    await expect(m.setScenario(1, save)).rejects.toThrow();
    const modified = await m.setScenario(1, {
      ...save,
      revision: result.revision,
    });
    expect(modified.versions.length).toBe(2);
    await expect(
      m.report(1, 1, { token: job!.token, value: "12" }),
    ).rejects.toThrow();
    const config = await m.save(1, {
      ...dto,
      template: undefined,
      login: undefined,
      password: undefined,
      revision: modified.revision,
    });
    expect(config.templateVersion).toBe(2);
    raw.template.forms[0]!.urlPattern = "https://different.example.org";
    await expect(
      m.setScenario(1, {
        ...saveScenario.parse(raw),
        revision: config.revision,
      }),
    ).rejects.toThrow();
    expect((await m.getScenario(1)).versions).toHaveLength(2);
  });
  it("upgrades legacy controls into steps and popups without changes to stored credentials", async () => {
    const template = m.templateSchema.parse({
      ...dto.template,
      dismissSelector: ".close",
      waitMs: 2500,
      clicks: [".menu", ".item"],
    });
    const row = await m.save(null, { ...dto, template });
    const oldJob = await m.claim(1, true);
    expect(oldJob).toMatchObject({ template });
    const current = await m.getScenario(row.id);
    const v = current.versions[0]!;
    expect(JSON.stringify(current)).not.toContain(dto.password);
    expect(v.dto.forms[0]!.steps[1]!.valueSource).toBe("credentials.password");
    expect(v.dto.forms[1]!.steps.map((s) => s.selector)).toEqual([
      ".menu",
      ".item",
      template.balanceSelector,
    ]);
    expect(v.dto.popups[0]!.closeSelector).toBe(".close");
    await m.setScenario(row.id, { revision: row.revision, template: v.dto });
    expect(await m.claim(1, true)).toMatchObject({
      password: dto.password,
      scenario: v.dto,
    });
  });
});
it("rejects incomplete, unsafe or order-specific scenarios", async () => {
  const { scenario } = await import("@/modules/marketplaces/templates");
  const read = {
    name: "Balance",
    action: "READ",
    selector: "#balance",
    fieldKey: "balance",
  };
  const page = {
    name: "Cabinet",
    pageType: "OTHER",
    urlPattern: "https://shop.example.org",
    steps: [read],
  };
  expect(scenario.safeParse({ forms: [page] }).success).toBe(true);
  for (const invalid of [
    { ...page, urlPattern: "http://localhost" },
    { ...page, steps: [] },
    {
      ...page,
      steps: [
        read,
        { ...read, action: "FILL", valueSource: "credentials.password" },
      ],
    },
    { ...page, pageType: "CHECKOUT" },
  ])
    expect(scenario.safeParse({ forms: [invalid] }).success).toBe(false);
  expect(
    scenario.safeParse({
      forms: [page],
      popups: [{ name: "window", selector: ".popup" }],
    }).success,
  ).toBe(false);
});

it("parses distinct point units and rejects blended values", () => {
  for (const text of ["Немає", "-1", "1 бал 2 бали", "12,345", ""])
    expect(m.points(text)).toBeNull();
  expect(m.points("Бонуси: 1 250,50 балів")).toBe(1250.5);
  expect(m.points("0 баллов")).toBe(0);
  expect(m.points("103 бонуси")).toBe(103);
});
