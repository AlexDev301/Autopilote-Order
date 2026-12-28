import { selectGroup } from "./groups";
import { randomUUID } from "node:crypto";
import {
  templateSchema,
  hasBonusRead,
  scenario,
  loadVersions,
  domains,
  saveScenario,
  packed,
} from "./templates";
export { templateSchema } from "./templates";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { decryptJson, encryptJson, sha256 } from "@/lib/crypto";
import { HttpError } from "@/shared/errors/http-error";
import type {
  MarketplaceAccount,
  Prisma,
  Ticket,
} from "@/generated/prisma/client";
import { getCatalog, type Site } from "@/modules/crm/sites";
import { hasScopes } from "@/modules/api-keys/api-key.scopes";
import { publishTicket } from "@/modules/tickets/tickets.service";

export const scopes = [
  "orders:write",
  "suppliers:credentials",
  "suppliers:read",
] as const;
export const form = z
  .object({
    name: z.string().trim().min(1).max(100),
    groupId: z.int().positive().nullable().optional(),
    previousGroupId: z.int().positive().nullable().optional(),
    runnerId: z.int().positive(),
    siteKey: z.string().min(1).max(512).nullable(),
    enabled: z.boolean(),
    bonusEnabled: z.boolean().optional(),
    bonusNotifyEmpty: z.boolean().optional(),
    bonusGate: z.enum(["LOW", "EMPTY", "ALWAYS"]).optional(),
    bonusThreshold: z
      .number()
      .min(0)
      .max(999999999999.99)
      .multipleOf(0.01)
      .nullable()
      .optional(),
    threshold: z
      .number()
      .min(0)
      .max(999999999999.99)
      .multipleOf(0.01)
      .nullable(),
    intervalMin: z.int().min(1).max(10080),
    template: templateSchema.optional(),
    login: z.string().trim().min(1).max(320).optional(),
    password: z.string().min(1).max(1024).optional(),
    revision: z.int().positive().optional(),
  })
  .strict();
const errors = {
  LOGIN:
    "Не удалось войти. Проверьте доступ, поля входа и возможный запрос 2FA.",
  PAGE: "Не удалось открыть страницу баланса. Проверьте адрес и шаги шаблона.",
  VALUE: "Не удалось прочитать одну сумму. Проверьте селектор баланса.",
  BONUS:
    "Не удалось прочитать бонусы. Проверьте шаг READ с fieldKey bonusBalance и его селектор.",
  TIMEOUT: "Истекло время проверки. Проверьте доступность сайта и шаблон.",
  BROWSER: "Не удалось запустить браузер исполнителя.",
};
const ticketId = z.uuid();
export const resultSchema = z.union([
  z
    .object({
      token: ticketId,
      value: z.string().min(1).max(160),
      bonus: z.string().max(160).optional(),
    })
    .strict(),
  z
    .object({
      token: ticketId,
      error: z.enum(
        Object.keys(errors) as [
          keyof typeof errors,
          ...(keyof typeof errors)[],
        ],
      ),
    })
    .strict(),
]);

// Разрешена ровно одна сумма. Две цифры из разных полей нельзя склеивать.
export function amount(raw: string): number | null {
  const clean = raw
    .replace(/[−–]/gu, "-")
    .replace(/[\u00a0\u202f]/gu, " ")
    .trim()
    .replace(
      /^(?:баланс|мой баланс|мій баланс|доступно|доступний баланс|остаток|balance)\s*[:=]?\s*/iu,
      "",
    )
    .replace(/^(?:грн\.?|₴|UAH)\s*/iu, "")
    .replace(/\s*(?:грн\.?|₴|UAH)$/iu, "")
    .trim();
  if (
    !/^[+-]?\s*(?:\d+|\d{1,3}(?: \d{3})+)(?:[.,]\d{1,2})?$/.test(clean) &&
    !/^[+-]?\s*\d{1,3}(?:,\d{3})+\.\d{1,2}$/.test(clean) &&
    !/^[+-]?\s*\d{1,3}(?:\.\d{3})+,\d{1,2}$/.test(clean)
  )
    return null;
  const n = Number(
    clean
      .replace(/\s/g, "")
      .replace(/[.,](?=\d{3}(?:[.,]|$))/g, "")
      .replace(",", "."),
  );
  return Number.isFinite(n) && Math.abs(n) < 1e12 ? n : null;
}

// Баллы имеют отдельные единицы. Суммы в гривнах и баллах не складываем.
export function points(raw: string): number | null {
  const unit =
    /\s*(?:бал(?:л(?:а|ов|ы)?|и|ів|а)?|бонус(?:и|ы|ів|ов|а)?|points?|б\.)$/iu;
  const value = amount(
    raw
      .trim()
      .replace(
        /^(?:бонусний баланс|бонусный баланс|баланс бонусів|баланс бонусов|бонуси|бонусы|баллы|бали|points|bonuses)\s*[:=]?\s*/iu,
        "",
      )
      .replace(unit, ""),
  );
  return value !== null && value >= 0 ? value : null;
}

const siteKey = (field: string, s: Site) =>
  field + (s.id ? ":id:" + s.id : ":name:" + s.name);
async function choices() {
  const [catalog, keys] = await Promise.all([
    getCatalog(),
    prisma.apiKey.findMany({
      where: {
        revokedAt: null,
        isActive: true,
        OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }],
      },
      select: { id: true, name: true, prefix: true, scopes: true },
      orderBy: { id: "asc" },
    }),
  ]);
  return {
    sites: catalog.sites.map((s) => ({
      value: siteKey(catalog.field, s),
      label: s.name + (s.id ? " (#" + s.id + ")" : ""),
      active: s.active,
    })),
    runners: keys
      .filter((k) => hasScopes(k.scopes, [...scopes]))
      .map((k) => ({ value: String(k.id), label: k.name + " · " + k.prefix })),
  };
}
function legacy(input: Prisma.JsonValue) {
  return (
    !!input &&
    typeof input === "object" &&
    !Array.isArray(input) &&
    "loginUrl" in input
  );
}
function present(row: MarketplaceAccount) {
  const { credentials: _secret, leaseHash: _hash, template, ...data } = row;
  const current = legacy(template) ? null : loadVersions(template)[0];
  const templateVersion = current === null ? 1 : (current?.version ?? 0);
  return {
    ...data,
    templateVersion,
    needsBonusStep: row.bonusEnabled && !hasBonusRead(current?.dto),
    checking: !!row.leaseUntil && row.leaseUntil > new Date(),
  };
}
export async function list() {
  const [options, rows, groups] = await Promise.all([
    choices(),
    prisma.marketplaceAccount.findMany({ orderBy: { id: "asc" } }),
    prisma.marketplaceGroup.findMany({
      select: selectGroup,
      orderBy: { nameKey: "asc" },
    }),
  ]);
  return { ...options, groups, items: rows.map(present) };
}
const conflict = () =>
  HttpError.conflict("Кабинет изменён. Обновите страницу.");
const release = { leaseUntil: null, leaseHash: null };
const prefix = (id: number) => "market-balance:" + id + ":";
const close = (tx: Prisma.TransactionClient, id: number, suffix = "") =>
  tx.ticket.updateMany({
    where: {
      dedupeKey: { startsWith: prefix(id) + suffix },
      status: { not: "CLOSE" },
    },
    data: { status: "CLOSE", resolvedAt: new Date() },
  });

export async function save(id: number | null, dto: z.infer<typeof form>) {
  const { login, password, revision, template, previousGroupId, ...data } = dto;
  const prev = id
    ? await prisma.marketplaceAccount.findUnique({ where: { id } })
    : null;
  if (id && (!prev || revision !== prev.revision)) throw conflict();
  if (prev && previousGroupId !== undefined && previousGroupId !== prev.groupId)
    throw conflict();
  if (
    data.groupId != null &&
    !(await prisma.marketplaceGroup.findUnique({
      where: { id: data.groupId },
      select: { id: true },
    }))
  )
    throw HttpError.conflict("Группа уже удалена. Выберите другую группу.");
  const options = await choices();
  if (
    !options.runners.some((k) => k.value === String(dto.runnerId)) &&
    (dto.enabled || prev?.runnerId !== dto.runnerId)
  )
    throw HttpError.badRequest(
      "Выберите активный ключ исполнителя с доступом к кабинетам.",
    );
  if (
    dto.siteKey &&
    prev?.siteKey !== dto.siteKey &&
    !options.sites.some((s) => s.value === dto.siteKey && s.active)
  )
    throw HttpError.badRequest("Сайт отсутствует в активном справочнике CRM.");
  const prior =
    prev && template ? templateSchema.safeParse(prev.template).data : null;
  if (prev && template && !prior) throw conflict();
  const hostChanged =
    prior &&
    template &&
    (new URL(prior.loginUrl).origin !== new URL(template.loginUrl).origin ||
      new URL(prior.balanceUrl).origin !== new URL(template.balanceUrl).origin);
  if (
    !!login !== !!password ||
    ((!prev || hostChanged || dto.runnerId !== prev.runnerId) &&
      !(login && password))
  )
    throw HttpError.badRequest(
      "Укажите логин и пароль. При смене сайта или исполнителя их нужно ввести заново.",
    );
  const credentials =
    login && password ? encryptJson({ login, password }) : prev!.credentials;
  if (!prev)
    return present(
      await prisma.marketplaceAccount.create({
        data: { ...data, credentials, template: template ?? packed([]) },
      }),
    );
  const reset = !!login || hostChanged;
  const tracking = data.bonusEnabled ?? prev.bonusEnabled;
  const toggleBonus = tracking !== prev.bonusEnabled;
  const policyChanged =
    toggleBonus ||
    (data.bonusGate !== undefined && data.bonusGate !== prev.bonusGate) ||
    (data.bonusNotifyEmpty !== undefined &&
      data.bonusNotifyEmpty !== prev.bonusNotifyEmpty) ||
    (data.bonusThreshold !== undefined &&
      data.bonusThreshold !== (prev.bonusThreshold?.toNumber() ?? null));
  const labelsOnly =
    !policyChanged &&
    !reset &&
    !template &&
    prev.runnerId === data.runnerId &&
    prev.siteKey === data.siteKey &&
    prev.enabled === data.enabled &&
    prev.intervalMin === data.intervalMin &&
    (prev.threshold?.toNumber() ?? null) === data.threshold;
  return prisma.$transaction(async (tx) => {
    const updated = await tx.marketplaceAccount.updateMany({
      where: {
        id: prev.id,
        revision,
        ...(data.groupId !== undefined && { groupId: prev.groupId }),
      },
      data: labelsOnly
        ? { name: data.name, groupId: data.groupId, revision: { increment: 1 } }
        : {
            ...data,
            ...(template && { template }),
            credentials,
            ...release,
            revision: { increment: 1 },
            nextAt: new Date(),
            ...((reset || toggleBonus) && {
              bonusBalance: null,
              bonusAt: null,
            }),
            ...((reset || !data.enabled || toggleBonus) && {
              bonusLevel: "OK",
            }),
            ...(!tracking &&
              toggleBonus &&
              prev.error === errors.BONUS && { error: null }),
            ...(reset && {
              balance: null,
              balanceAt: null,
              checkedAt: null,
              history: [],
              error: null,
            }),
            ...((reset || !data.enabled) && { level: "OK", error: null }),
          },
    });
    if (!updated.count) throw conflict();
    if (reset || !data.enabled) await close(tx, prev.id);
    else if (toggleBonus) {
      await close(tx, prev.id, "bonus:");
      if (!tracking && prev.error === errors.BONUS)
        await close(tx, prev.id, "error");
    }
    return present(
      await tx.marketplaceAccount.findUniqueOrThrow({ where: { id: prev.id } }),
    );
  });
}

export async function remove(id: number, revision: number) {
  await prisma.$transaction(async (tx) => {
    if (
      !(await tx.marketplaceAccount.deleteMany({ where: { id, revision } }))
        .count
    )
      throw conflict();
    await close(tx, id);
  });
}

export async function requestCheck(id: number) {
  const account = await prisma.marketplaceAccount.findUnique({ where: { id } });
  if (
    !account ||
    (!legacy(account.template) && !loadVersions(account.template).length)
  )
    throw HttpError.badRequest("Сначала сохраните шаблон баланса.");
  const now = new Date();
  const r = await prisma.marketplaceAccount.updateMany({
    where: {
      id,
      revision: account.revision,
      enabled: true,
      OR: [{ leaseUntil: null }, { leaseUntil: { lte: now } }],
    },
    data: { nextAt: now },
  });
  if (!r.count)
    throw HttpError.conflict(
      "Проверка уже выполняется или мониторинг выключен.",
    );
}

// Выдача атомарна даже при нескольких репликах runner с одним ключом.
export async function claim(
  runnerId: number,
  supportsTemplates = false,
  supportsBonus = false,
) {
  const token = randomUUID();
  return prisma.$transaction(async (tx) => {
    const [row] = await tx.$queryRaw<{ id: number }[]>`
      SELECT id FROM marketplace_accounts WHERE runner_id=${runnerId} AND enabled
        AND (NOT bonus_enabled OR ${supportsTemplates && supportsBonus})
        AND (template ->> 'loginUrl' IS NOT NULL OR
             (${supportsTemplates} AND template -> 'versions' -> 0 IS NOT NULL))
        AND next_at <= (now() AT TIME ZONE 'UTC')
        AND (lease_until IS NULL OR lease_until <= (now() AT TIME ZONE 'UTC'))
      ORDER BY next_at, id LIMIT 1 FOR UPDATE SKIP LOCKED`;
    if (!row) return null;
    const account = await tx.marketplaceAccount.update({
      where: { id: row.id },
      data: {
        leaseHash: sha256(token),
        leaseUntil: new Date(Date.now() + 180_000),
      },
    });
    const access = decryptJson<{ login: string; password: string }>(
      account.credentials,
    );
    if (!access) throw HttpError.conflict("Сохраните данные входа заново.");
    return {
      id: account.id,
      token,
      revision: account.revision,
      ...(account.bonusEnabled && { bonusEnabled: true }),
      // До сохранения в редакторе сохраняем точное поведение старых селекторов и задержек.
      ...(supportsTemplates && !legacy(account.template)
        ? { scenario: scenario.parse(loadVersions(account.template)[0]!.dto) }
        : { template: templateSchema.parse(account.template) }),
      ...access,
    };
  });
}
const money = (value: number) => value.toFixed(2) + " грн";
export async function report(
  runnerId: number,
  id: number,
  input: z.infer<typeof resultSchema>,
) {
  const value = "value" in input ? amount(input.value) : null;
  const mainError =
    "error" in input
      ? errors[input.error]
      : value === null
        ? errors.VALUE
        : null;
  const result = await prisma.$transaction(async (tx) => {
    const now = new Date();
    const lease = await tx.marketplaceAccount.updateMany({
      where: {
        id,
        runnerId,
        enabled: true,
        leaseHash: sha256(input.token),
        leaseUntil: { gt: now },
      },
      data: release,
    });
    if (!lease.count)
      throw HttpError.conflict(
        "Проверка уже закрыта, устарела или выдана другому исполнителю.",
      );
    const row = await tx.marketplaceAccount.findUniqueOrThrow({
      where: { id },
      include: { group: { select: selectGroup } },
    });
    const cabinet = row.group ? row.group.name + " · " + row.name : row.name;
    const bonus =
      row.bonusEnabled && "bonus" in input && input.bonus
        ? points(input.bonus)
        : null;
    const error =
      mainError ?? (row.bonusEnabled && bonus === null ? errors.BONUS : null);
    const threshold = row.threshold?.toNumber() ?? null;
    const bonusThreshold = row.bonusThreshold?.toNumber() ?? 0;
    const bonusLow = bonus !== null && bonus <= bonusThreshold;
    let bonusLevel = row.bonusLevel;
    if (!row.bonusEnabled) bonusLevel = "OK";
    else if (bonus !== null) {
      if (bonus === 0 && row.bonusNotifyEmpty) bonusLevel = "EMPTY";
      else bonusLevel = bonusLow && bonusThreshold > 0 ? "LOW" : "OK";
    }

    // Пересчитываем и при неизменном минусе. Прошлые баллы не заменяют пропущенное чтение.
    let level = row.level;
    if (value !== null) {
      if (value >= 0)
        level = threshold !== null && value <= threshold ? "LOW" : "OK";
      else if (!row.bonusEnabled || row.bonusGate === "ALWAYS")
        level = "NEGATIVE";
      else if (bonus !== null) {
        const warn = row.bonusGate === "EMPTY" ? bonus === 0 : bonusLow;
        level = warn ? "NEGATIVE" : "OK";
      }
    }
    const history = [
      {
        at: now.toISOString(),
        value,
        error,
        ...(row.bonusEnabled && { bonus }),
      },
      ...(Array.isArray(row.history) ? row.history : []),
    ].slice(0, 100);
    await tx.marketplaceAccount.update({
      where: { id },
      data: {
        history,
        level,
        bonusLevel,
        error,
        checkedAt: now,
        nextAt: new Date(now.getTime() + row.intervalMin * 60_000),
        ...(value !== null && { balance: value, balanceAt: now }),
        ...(bonus !== null && { bonusBalance: bonus, bonusAt: now }),
      },
    });
    const tickets: Ticket[] = [];
    async function alert(
      key: string,
      title: string,
      massage: string,
      critical = false,
    ) {
      tickets.push(
        await tx.ticket.create({
          data: {
            source: "BACKEND",
            severity: critical ? "CRITICAL" : "HIGH",
            dedupeKey: prefix(id) + key,
            title: title + " · " + cabinet,
            massage,
          },
        }),
      );
    }
    if (error && error !== row.error) {
      if (row.error) await close(tx, id, "error");
      await alert("error", "Не удалось проверить баланс", error);
    } else if (!error && row.error) await close(tx, id, "error");
    const summary = [
      "Баланс маркетплейса " + (value === null ? "не прочитан" : money(value)),
      ...(row.bonusEnabled
        ? [
            "Бонусы " + (bonus === null ? "не прочитаны" : bonus + " бал."),
            "Порог бонусов " + bonusThreshold + " бал.",
          ]
        : []),
    ].join("\n");
    if (level !== row.level) {
      await close(tx, id, "amount:");
      if (level !== "OK" && !(row.level === "NEGATIVE" && level === "LOW")) {
        const negative = level === "NEGATIVE";
        await alert(
          "amount:" + level,
          negative ? "Отрицательный баланс" : "Низкий баланс",
          summary +
            (threshold === null || negative
              ? ""
              : "\nПорог баланса " + money(threshold)),
          negative,
        );
      }
    }
    if (bonusLevel !== row.bonusLevel) {
      await close(tx, id, "bonus:");
      if (
        bonusLevel !== "OK" &&
        !(row.bonusLevel === "EMPTY" && bonusLevel === "LOW")
      ) {
        const empty = bonusLevel === "EMPTY";
        await alert(
          "bonus:" + bonusLevel,
          empty ? "Закончились бонусы" : "Мало бонусов",
          summary,
          empty,
        );
      }
    }
    return { tickets, ...(row.bonusEnabled && { bonusRead: bonus !== null }) };
  });
  const { tickets, ...extra } = result;
  for (const ticket of tickets) publishTicket(ticket);
  return { ok: true, read: value !== null, ...extra };
}

export async function getScenario(id: number) {
  const row = await prisma.marketplaceAccount.findUnique({ where: { id } });
  if (!row) throw conflict();
  return {
    id,
    name: row.name,
    revision: row.revision,
    enabled: row.enabled,
    bonusEnabled: row.bonusEnabled,
    versions: loadVersions(row.template),
  };
}

export async function setScenario(
  id: number,
  body: z.infer<typeof saveScenario>,
) {
  const { template, revision, login, password } = body;
  return prisma.$transaction(async (tx) => {
    const row = await tx.marketplaceAccount.findUnique({ where: { id } });
    if (!row || revision !== row.revision) throw conflict();
    if (row.bonusEnabled && !hasBonusRead(template))
      throw HttpError.badRequest(
        "Добавьте шаг READ с fieldKey bonusBalance или выключите учёт бонусов в настройках кабинета.",
      );
    const versions = loadVersions(row.template);
    const current = versions[0];
    const changed = current && domains(template) !== domains(current.dto);
    if (!!login !== !!password || (changed && !(login && password)))
      throw HttpError.badRequest(
        "При смене домена введите логин и пароль кабинета заново.",
      );
    const version = {
      version: (current?.version ?? 0) + 1,
      at: new Date().toISOString(),
      dto: template,
    };
    const updated = await tx.marketplaceAccount.updateMany({
      where: { id, revision },
      data: {
        template: packed([version, ...versions]),
        revision: { increment: 1 },
        nextAt: new Date(),
        ...release,
        ...(login &&
          password && {
            credentials: encryptJson({ login, password }),
            level: "OK",
            bonusLevel: "OK",
            bonusBalance: null,
            bonusAt: null,
            error: null,
            balance: null,
            checkedAt: null,
            balanceAt: null,
            history: [],
          }),
      },
    });
    if (!updated.count) throw conflict();
    if (login) await close(tx, id);
    return {
      id,
      name: row.name,
      revision: revision + 1,
      enabled: row.enabled,
      bonusEnabled: row.bonusEnabled,
      versions: [version, ...versions].slice(0, 20),
    };
  });
}
