import { env } from '@/config/env';
import type { Prisma } from '@/generated/prisma/client';
import { prisma } from '@/lib/prisma';
import { HttpError } from '@/shared/errors/http-error';
import { z } from 'zod';

// Настройки сервиса, которые меняются на лету (панель / бот). Каждая группа - отдельный ключ в app_settings.

export const refusalMonitoringSchema = z.object({
  // Включить мониторинг отказов покупателя
  enabled: z.boolean().default(false),
  // Как часто проверять SalesDrive на отказы, сек (каждая проверка - 1+ запрос из лимита 1000/сутки)
  intervalSec: z.int().min(120, 'Минимум 120 с (лимиты SalesDrive)').max(86_400).default(300),
  // Сколько часов после создания задания следить за отказом
  windowHours: z.int().min(1).max(24 * 30).default(72),
  // Доп. ID статусов отказа (основной способ - справочник crmStatuses с ролью REFUSAL)
  statusIds: z.array(z.int().positive()).max(50).default([]),
  // Считать отказом заполненную «причину отказа» (rejectionReasonId) в заявке
  useRejectionReason: z.boolean().default(true),
  // Отказ до отправки поставщику - снять задание автоматически
  autoCancelBeforeSupplier: z.boolean().default(true)
});

/** Роли статуса заявки SalesDrive в сервисе */
export const CRM_STATUS_ROLES = {
  REFUSAL: 'Отказ покупателя (мониторинг отказов)',
  SHIPPED: 'Посылка передана перевозчику (факт отправки)',
  ON_PLACED: 'Ставить, когда заказ размещён у поставщика',
  ON_TTN: 'Ставить, когда получена ТТН',
  ON_FAILED: 'Ставить при ошибке автозаказа',
  DELIVERED: 'Покупатель забрал заказ (для аналитики)',
  RETURNED: 'Возврат: покупатель не забрал (для аналитики)'
} as const;
export type CrmStatusRole = keyof typeof CRM_STATUS_ROLES;
const OWN_ROLES: CrmStatusRole[] = ['ON_PLACED', 'ON_TTN', 'ON_FAILED'];
/** Статусы, по которым сервис узнаёт исход заказа после отправки (только читает, сам не ставит) */
const OUTCOME_ROLES: CrmStatusRole[] = ['DELIVERED', 'RETURNED'];

export const crmStatusItemSchema = z.object({
  name: z.string().trim().min(1).max(100),
  // ID статуса в SalesDrive; можно оставить пустым и указать позже
  id: z.int().positive().nullable().default(null),
  roles: z.array(z.enum(Object.keys(CRM_STATUS_ROLES) as [CrmStatusRole, ...CrmStatusRole[]])).default([])
});

/** Справочник статусов заявки SalesDrive, с которыми работает сервис */
export const crmStatusesSchema = z.object({
  items: z
    .array(crmStatusItemSchema)
    .max(200)
    .default([
      { name: 'Відмова', id: null, roles: ['REFUSAL'] },
      { name: 'Скасовано', id: null, roles: ['REFUSAL'] }
    ])
});

/**
 * Колонка «Статус автозамовлення»: код статуса задания -> ID опции списка в CRM
 * (null / нет - писать текст статуса).
 */
export const crmTaskStatusValuesSchema = z.object({
  values: z.record(z.string(), z.union([z.int().positive(), z.string().min(1)]).nullable()).default({}),
  // Передавать ли колонку «Статус автозаказа» в CRM вообще (каждая смена статуса - запрос к SalesDrive, тратит лимиты)
  enabled: z.boolean().default(true),
  // Статусы, которые в CRM не передаются (коды CRM_TASK_STATUSES): смена на такой статус запроса не делает
  skip: z.array(z.string().max(40)).max(100).default([])
});

/**
 * Проверка покупателя в BlackBox (blackbox.net.ua). Ключ API - только в env (BLACKBOX_API_KEY), остальное - здесь.
 * Значения по умолчанию берутся из env (BLACKBOX_ACTION, BLACKBOX_MIN_TRACKS, BLACKBOX_CHECK, BLACKBOX_CACHE_HOURS),
 * поэтому до первого сохранения в панели поведение прежнее.
 */
export const blackboxSchema = z.object({
  // Проверять покупателей. false - задания уходят BAS без проверки (ключ API может оставаться в env)
  enabled: z.boolean().default(true),
  // Когда спрашивать BlackBox: EVERY_ORDER - по каждому заказу при получении из CRM (каждый раз новый запрос);
  // PERIOD - один раз за период по телефону: повторные заказы покупателя в течение periodHours берут прошлый ответ
  recheck: z.enum(['EVERY_ORDER', 'PERIOD']).default(env.BLACKBOX_CACHE_HOURS > 0 ? 'PERIOD' : 'EVERY_ORDER'),
  periodHours: z.int().min(1).max(24 * 90).default(Math.max(1, env.BLACKBOX_CACHE_HOURS)),
  // Кого проверять: ALL - всех, COD - только заказы с наложенным платежом
  scope: z.enum(['ALL', 'COD']).default(env.BLACKBOX_CHECK === 'cod' ? 'COD' : 'ALL'),
  // Порог: задание не обрабатывается автоматически до решения оператора, если невыкупов не меньше holdMinTracks
  // ИЛИ убытков продавцов не меньше holdMinLoss грн (0 - сумму не учитывать)
  holdMinTracks: z.int().min(1).max(100).default(env.BLACKBOX_MIN_TRACKS),
  holdMinLoss: z.number().min(0).max(1_000_000).default(0),
  // Учитывать невыкупы только за последние N месяцев (0 - за всё время)
  lookbackMonths: z.int().min(0).max(120).default(0),
  // Достиг порога: HOLD - ждёт решения оператора; FLAG - только пометка и тикет, задание идёт BAS
  action: z.enum(['HOLD', 'FLAG']).default(env.BLACKBOX_ACTION === 'flag' ? 'FLAG' : 'HOLD')
});

/** Отслеживание исхода заказов после отправки (забрал / возврат) - для аналитики */
export const outcomeTrackingSchema = z.object({
  enabled: z.boolean().default(true),
  // Как часто спрашивать SalesDrive (1 запрос на страницу заявок; лимит SalesDrive 1000 в сутки)
  intervalSec: z.int().min(600, 'Минимум 600 с (лимиты SalesDrive)').max(86_400).default(1800),
  // При первом запуске - заявки, изменённые за последние N дней
  windowDays: z.int().min(1).max(90).default(30)
});

/**
 * Группы способов доставки и оплаты (ID из справочников CRM) - для условий в шаблонах поставщиков:
 * блок IF с when.delivery: ["group:np"] выполнится для любого способа доставки из группы «np».
 */
const methodGroup = z.object({
  key: z.string().regex(/^[a-z0-9_-]{1,40}$/, 'Ключ группы: латиница в нижнем регистре, цифры, - и _'),
  name: z.string().trim().min(1).max(80),
  crmIds: z.array(z.int().positive()).max(100).default([])
});
/** Общая проверка для условий шаблона и исключений из тикетов. Пустой список ничего не выбирает. */
export function matchesMethod(
  tokens: string[],
  crmId: number | null,
  groups: { key: string; crmIds: number[] }[]
) {
  if (crmId === null) return false;
  return tokens.some(token =>
    token.startsWith('method:')
      ? Number(token.slice(7)) === crmId
      : token.startsWith('group:') && groups.some(g => g.key === token.slice(6) && g.crmIds.includes(crmId))
  );
}

const uniqueKeys = (groups: { key: string }[]) => new Set(groups.map(g => g.key)).size === groups.length;
export const methodGroupsSchema = z.object({
  delivery: z.array(methodGroup).max(50).default([]).refine(uniqueKeys, 'Ключи групп доставки повторяются'),
  payment: z.array(methodGroup).max(50).default([]).refine(uniqueKeys, 'Ключи групп оплаты повторяются')
});

/**
 * Ротация скриншотов BAS: чтобы S3 не забивался. Правило - «задания в этих статусах: удалять скриншоты старше N дней».
 * Для каждого скриншота применяется самый короткий срок из подходящих правил.
 */
export const TASK_STATUSES = [
  'NEW',
  'PROCESSING',
  'WAITING_TTN',
  'TTN_RECEIVED',
  'COMPLETED',
  'FAILED',
  'CANCELED',
  'AWAITING_DECISION',
  'OWN_STOCK'
] as const;
const rotationRule = z.object({
  statuses: z.array(z.enum(TASK_STATUSES)).min(1, 'Выберите хотя бы один статус'),
  afterDays: z.int().min(1).max(3650)
});
export const screenshotRotationSchema = z.object({
  enabled: z.boolean().default(false),
  rules: z
    .array(rotationRule)
    .max(20)
    .default([
      { statuses: ['COMPLETED'], afterDays: 7 },
      { statuses: ['FAILED', 'CANCELED'], afterDays: 30 }
    ]),
  // Скриншоты без задания (загружены без orderId) - удалять через N дней; null - не трогать
  orphanDays: z.int().min(1).max(3650).nullable().default(30),
  // Не удалять скриншоты, приложенные к тикетам (по ним разбирают ошибки)
  keepTicketShots: z.boolean().default(true),
  // Не удалять скриншоты, снятые при ошибке (phase=ERROR)
  keepErrorShots: z.boolean().default(false)
});

export const orderViewSchema = z.object({ showTotals: z.boolean().default(false) });

export const crmHistorySchema = z.object({ days: z.int().min(2).max(365).default(30) });
export const SETTINGS = {
  crmHistory: crmHistorySchema,
  orderView: orderViewSchema,
  refusalMonitoring: refusalMonitoringSchema,
  methodGroups: methodGroupsSchema,
  screenshotRotation: screenshotRotationSchema,
  outcomeTracking: outcomeTrackingSchema,
  blackbox: blackboxSchema,
  crmStatuses: crmStatusesSchema,
  crmTaskStatusValues: crmTaskStatusValuesSchema
} as const;

export type SettingKey = keyof typeof SETTINGS;
export type SettingValue<K extends SettingKey> = z.infer<(typeof SETTINGS)[K]>;
export type CrmStatusItem = z.infer<typeof crmStatusItemSchema>;

const CACHE_MS = 10_000;
const cache = new Map<SettingKey, { value: unknown; at: number }>();

export async function get<K extends SettingKey>(key: K): Promise<SettingValue<K>> {
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.value as SettingValue<K>;
  const row = await prisma.appSetting.findUnique({ where: { key } });
  // Значения по умолчанию + сохранённые (новые поля в схеме подхватываются автоматически)
  const value = SETTINGS[key].parse({ ...((row?.value as object | null) ?? {}) }) as SettingValue<K>;
  cache.set(key, { value, at: Date.now() });
  return value;
}

export async function getAll() {
  const entries = await Promise.all((Object.keys(SETTINGS) as SettingKey[]).map(async k => [k, await get(k)] as const));
  return Object.fromEntries(entries) as { [K in SettingKey]: SettingValue<K> };
}

/** Частичное обновление группы настроек (с проверкой согласованности статусов) */
export async function update<K extends SettingKey>(key: K, patch: Partial<SettingValue<K>>, userId?: number) {
  const current = await get(key);
  const parsed = SETTINGS[key].safeParse({ ...current, ...patch });
  if (!parsed.success) throw HttpError.badRequest('Неверные настройки', z.flattenError(parsed.error as z.ZodError).fieldErrors);
  const value = parsed.data as SettingValue<K>;

  const refusal = key === 'refusalMonitoring' ? (value as SettingValue<'refusalMonitoring'>) : await get('refusalMonitoring');
  const statuses = key === 'crmStatuses' ? (value as SettingValue<'crmStatuses'>) : await get('crmStatuses');
  assertStatusesConsistent(statuses.items, refusal.statusIds);

  await prisma.appSetting.upsert({
    where: { key },
    create: { key, value: value as Prisma.InputJsonValue, updatedById: userId },
    update: { value: value as Prisma.InputJsonValue, updatedById: userId }
  });
  cache.set(key, { value, at: Date.now() });
  return value;
}

// ---------------------------------------------------------------------------
// Статусы CRM: справочник + роли
// ---------------------------------------------------------------------------

type OwnRole = 'ON_PLACED' | 'ON_TTN' | 'ON_FAILED';
const ENV_OWN: Record<OwnRole, number | undefined> = {
  ON_PLACED: env.SALESDRIVE_STATUS_ON_PLACED,
  ON_TTN: env.SALESDRIVE_STATUS_ON_TTN,
  ON_FAILED: env.SALESDRIVE_STATUS_ON_FAILED
};

function ownIdsOf(items: CrmStatusItem[]) {
  const own = new Map<number, string>();
  for (const role of OWN_ROLES) {
    const fromItems = items.find(i => i.roles.includes(role) && i.id)?.id ?? undefined;
    const id = fromItems ?? ENV_OWN[role as OwnRole];
    if (id) own.set(id, fromItems ? `роль ${role}` : `SALESDRIVE_STATUS_${role}`);
  }
  return own;
}

/**
 * Статусы, которые сервис сам ставит заявке (размещён / ТТН / ошибка), нельзя считать отказом -
 * иначе своя же запись «ошибка» будет принята за отказ покупателя.
 */
function assertStatusesConsistent(items: CrmStatusItem[], extraRefusalIds: number[]) {
  const names = new Set<string>();
  for (const i of items) {
    const n = i.name.toLowerCase();
    if (names.has(n)) throw HttpError.badRequest(`Статус «${i.name}» указан дважды`);
    names.add(n);
    if (i.roles.includes('REFUSAL') && i.roles.some(r => r !== 'REFUSAL')) {
      throw HttpError.badRequest(`Статус «${i.name}» не может быть одновременно отказом и статусом с другой ролью`);
    }
    // «Забрал» и «возврат» - разные исходы; и это не статусы, которые ставит сам сервис
    const outcome = i.roles.filter(r => OUTCOME_ROLES.includes(r));
    if (outcome.length > 1) throw HttpError.badRequest(`Статус «${i.name}» не может быть одновременно «забрал» и «возврат»`);
    if (outcome.length && i.roles.some(r => OWN_ROLES.includes(r))) {
      throw HttpError.badRequest(`Статус «${i.name}»: «забрал» / «возврат» нельзя совмещать со статусом, который ставит сервис`);
    }
  }
  for (const role of OWN_ROLES) {
    if (items.filter(i => i.roles.includes(role)).length > 1) {
      throw HttpError.badRequest(`Роль ${role} может быть только у одного статуса`);
    }
  }
  const own = ownIdsOf(items);
  const refusalIds = [...extraRefusalIds, ...items.filter(i => i.roles.includes('REFUSAL') && i.id).map(i => i.id!)];
  const clash = refusalIds.filter(id => own.has(id));
  if (clash.length) {
    throw HttpError.badRequest(
      `Статус ${clash.join(', ')} сервис сам ставит заявке (${clash.map(id => own.get(id)).join(', ')}) - его нельзя считать отказом`
    );
  }
}

/** ID статусов отказа: справочник (роль REFUSAL, с ID) + доп. statusIds */
export async function refusalStatusIds() {
  const [statuses, refusal] = await Promise.all([get('crmStatuses'), get('refusalMonitoring')]);
  return [...new Set([...refusal.statusIds, ...statuses.items.filter(i => i.roles.includes('REFUSAL') && i.id).map(i => i.id!)])];
}

/** ID статуса, который сервис ставит заявке на событии (справочник, иначе .env) */
export async function ownStatusId(role: OwnRole) {
  const statuses = await get('crmStatuses');
  return statuses.items.find(i => i.roles.includes(role) && i.id)?.id ?? ENV_OWN[role];
}

export async function updateStatusItems(fn: (items: CrmStatusItem[]) => CrmStatusItem[], userId?: number) {
  const cur = await get('crmStatuses');
  return update('crmStatuses', { items: fn(cur.items.map(i => ({ ...i, roles: [...i.roles] }))) }, userId);
}

export async function setTaskStatusValue(code: string, value: number | string | null, userId?: number) {
  const cur = await get('crmTaskStatusValues');
  return update('crmTaskStatusValues', { values: { ...cur.values, [code]: value } }, userId);
}

/** Сбросить кэш настроек (после изменений в БД в обход сервиса) */
export function invalidateCache() {
  cache.clear();
}

/** ID статусов CRM по исходу заказа: DELIVERED - забрал, RETURNED - возврат */
export async function outcomeStatusIds(): Promise<{ delivered: number[]; returned: number[] }> {
  const { items } = await get('crmStatuses');
  const ids = (role: CrmStatusRole) => items.filter(i => i.roles.includes(role) && i.id).map(i => i.id!);
  return { delivered: ids('DELIVERED'), returned: ids('RETURNED') };
}
