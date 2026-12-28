import { selectGroup } from "./groups";
import { randomUUID } from "node:crypto";
import {
  templateSchema,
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
  TIMEOUT: "Истекло время проверки. Проверьте доступность сайта и шаблон.",
  BROWSER: "Не удалось запустить браузер исполнителя.",
};
const ticketId = z.uuid();
export const resultSchema = z.union([
  z.object({ token: ticketId, value: z.string().min(1).max(160) }).strict(),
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
  const templateVersion = legacy(template)
    ? 1
    : (loadVersions(template)[0]?.version ?? 0);
  return {
    ...data,
    templateVersion,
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
  const labelsOnly =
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
export async function claim(runnerId: number, supportsTemplates = false) {
  const token = randomUUID();
  return prisma.$transaction(async (tx) => {
    const [row] = await tx.$queryRaw<{ id: number }[]>`
      SELECT id FROM marketplace_accounts WHERE runner_id=${runnerId} AND enabled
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
  const error =
    "error" in input
      ? errors[input.error]
      : value === null
        ? errors.VALUE
        : null;
  const notification = await prisma.$transaction(async (tx) => {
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
    const threshold = row.threshold?.toNumber() ?? null;
    const level =
      value === null
        ? row.level
        : value < 0
          ? "NEGATIVE"
          : threshold !== null && value <= threshold
            ? "LOW"
            : "OK";
    const history = [
      { at: now.toISOString(), value, error },
      ...(Array.isArray(row.history) ? row.history : []),
    ].slice(0, 100);
    await tx.marketplaceAccount.update({
      where: { id },
      data: {
        history,
        level,
        error,
        checkedAt: now,
        nextAt: new Date(now.getTime() + row.intervalMin * 60_000),
        ...(value !== null && { balance: value, balanceAt: now }),
      },
    });
    let ticket: Ticket | null = null;
    if (error) {
      if (!row.error)
        ticket = await tx.ticket.create({
          data: {
            source: "BACKEND",
            severity: "HIGH",
            dedupeKey: prefix(id) + "error",
            title: "Не удалось проверить баланс · " + cabinet,
            massage: error,
          },
        });
    } else if (value !== null) {
      if (row.error) await close(tx, id, "error");
      if (level !== row.level) {
        await close(tx, id, "amount");
        if (level !== "OK" && !(row.level === "NEGATIVE" && level === "LOW")) {
          const negative = level === "NEGATIVE";
          ticket = await tx.ticket.create({
            data: {
              source: "BACKEND",
              severity: negative ? "CRITICAL" : "HIGH",
              dedupeKey: prefix(id) + "amount:" + level,
              title:
                (negative ? "Отрицательный баланс" : "Низкий баланс") +
                " · " +
                cabinet,
              massage:
                "Баланс маркетплейса " +
                money(value) +
                (threshold === null ? "" : ". Порог " + money(threshold)) +
                ".",
            },
          });
        }
      }
    }
    return ticket;
  });
  if (notification) publishTicket(notification);
  return { ok: true, read: value !== null };
}

export async function getScenario(id: number) {
  const row = await prisma.marketplaceAccount.findUnique({ where: { id } });
  if (!row) throw conflict();
  return {
    id,
    name: row.name,
    revision: row.revision,
    enabled: row.enabled,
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
      versions: [version, ...versions].slice(0, 20),
    };
  });
}
