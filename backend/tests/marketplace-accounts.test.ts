import { beforeEach, describe, expect, it } from "vitest";
import { HAS_TEST_DB } from "./setup";
const { prisma } = await import("@/lib/prisma");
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
      "TRUNCATE marketplace_accounts, tickets, api_keys, app_settings RESTART IDENTITY CASCADE",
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
});
