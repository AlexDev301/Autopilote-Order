/**
 * Функции обращения к API, по одной на эндпоинт.
 * Здесь только HTTP: никаких React-хуков, кэша и уведомлений - это слой ниже React Query.
 * Так функции легко переиспользовать (в хуках, в тестах, в скриптах) и подменять.
 */
import { http, refreshSession } from './http';
import { isMonitorSlot } from './types';
import type {
  AnalyticsSummary,
  BlackboxReportDraft,
  BlackboxReportDto,
  BlackboxReportRow,
  CallDto,
  CallListQuery,
  CallRow,
  PeriodQuery,
  ApiKey,
  BlackboxStatus,
  BlackboxTestResult,
  ApiKeyScope,
  ApiKeyWithSecret,
  AuthSession,
  Checklist,
  CreateApiKeyDto,
  CrmDictionary,
  CrmSyncRunResult,
  CrmSyncSettingsDto,
  CrmSyncStatus,
  CrmTaskStatuses,
  DecisionDto,
  DictionaryImportResult,
  DictionaryItem,
  FileKind,
  LoginResponse,
  Order,
  OrderPlan,
  OrdersQuery,
  OrderTotals,
  OrderStats,
  OutboxPage,
  OutboxStatus,
  Paginated,
  ProductLookupStatus,
  ProductLookupTestRow,
  RefusalsStatus,
  SaveTemplateDto,
  Settings,
  SettingsPatch,
  StoredFile,
  Supplier,
  SupplierDto,
  SupplierTtnMode,
  TelegramLink,
  TelegramLinkCode,
  TemplateResponse,
  TemplateSlot,
  MonitorKind,
  KnownSupplierStatus,
  NpStatus,
  NpWarehouseRow,
  SupplierApiAdapter,
  SupplierApiRun,
  SupplierApiTest,
  SupplierStatus,
  SupplierStatusColor,
  TemplateVariantsOverview,
  TemplatesMeta,
  TemplateVersion,
  ResolvedServiceItem,
  ServiceOrderItem,
  ServiceOrderRun,
  ServiceOrdersList,
  ServiceOrderTask,
  ServiceOrderTaskDto,
  TicketKind,
  AiAssistRequest,
  AiAssistResponse,
  AiStatus,
  OrderScreenshot,
  RotationPreview,
  ScreenshotRotation,
  Ticket,
  TicketsQuery,
  TicketStatus,
  TwoFactorSetup,
  UpdateApiKeyDto,
  UpdateOrderDto,
  User,
  UserRole,
  UserSession
} from './types';

/** Убираем пустые значения: axios иначе отправит ?search=&supplierId= */
function cleanParams<T extends object>(params: T): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(params).filter(
      ([, v]) => v !== undefined && v !== null && v !== '' && !(Array.isArray(v) && v.length === 0)
    )
  );
}

// ── Авторизация и кабинет ──────────────────────────────────────────────────
export const authApi = {
  login: (login: string, password: string) =>
    http.post<LoginResponse>('/auth/login', { login, password }).then(r => r.data),
  verifyTwoFactor: (challengeToken: string, code: string) =>
    http.post<AuthSession>('/auth/2fa/verify', { challengeToken, code }).then(r => r.data),
  refresh: refreshSession,
  logout: () => http.post('/auth/logout').then(() => undefined),
  logoutAll: () => http.post('/auth/logout-all').then(() => undefined),
  me: () => http.get<User>('/auth/me').then(r => r.data),
  sessions: () => http.get<UserSession[]>('/auth/sessions').then(r => r.data),
  changePassword: (currentPassword: string, newPassword: string) =>
    http.post('/auth/change-password', { currentPassword, newPassword }).then(() => undefined),
  setupTwoFactor: () => http.post<TwoFactorSetup>('/auth/2fa/setup').then(r => r.data),
  enableTwoFactor: (code: string) =>
    http.post<{ twoFactorEnabled: true }>('/auth/2fa/enable', { code }).then(r => r.data),
  disableTwoFactor: (password: string, code: string) =>
    http.post<{ twoFactorEnabled: false }>('/auth/2fa/disable', { password, code }).then(r => r.data)
};

// ── Задания ────────────────────────────────────────────────────────────────
export type ManualChange = {updatedAt: string} & (
  {action:'LINK';supplierId:number;supplierOrderId:string} |
  {action:'TASK';taskStatus:'COMPLETED'|'FAILED'|'CANCELED'} |
  {action:'CRM';crmStatusId:number} |
  {action:'REFUSAL';shipment:'BEFORE'|'AFTER'|'UNKNOWN';crmStatusId?:number}
);

const orderParams = (q:OrdersQuery) => cleanParams({
          ...q,
          supplierStatusIds: q.supplierStatusIds?.join(','),
          deliveryMethodIds: q.deliveryMethodIds?.join(','),
          paymentMethodIds: q.paymentMethodIds?.join(','),
          taskStatus: q.taskStatus?.join(',')
        });

export type OrderSelection = Pick<Order,'id'|'originalId'|'taskStatus'|'supplierId'|'updatedAt'> & {
  supplierTtnReview?: {from:string|null;to:string;at:string}|null;
};
export type BulkAction = 'CHECK'|'CRM'|'STOCK'|'RETRY'|'CANCEL'|'COMPLETED'|'FAILED'|'CONFIRM';
export type BulkResult = {id:number;state:'ok'|'queued'|'skip'|'error';message:string};
export const ordersApi = {
  selection:(q:OrdersQuery)=>http.get<OrderSelection[]>('/orders/selection',{params:orderParams(q)}).then(r=>r.data),
  bulk:(action:BulkAction,rows:OrderSelection[])=>http.post<BulkResult[]>('/orders/bulk',{
    action,rows:rows.map(({id,updatedAt,supplierTtnReview:r})=>({id,updatedAt,
      ...(action==='CONFIRM'&&r&&{review:{from:r.from,to:r.to,at:r.at}})}))
  },{timeout:120000}).then(r=>r.data),
  manual: (id:number,dto:ManualChange) => http.post<{crmQueued:boolean;cancellationQueued:boolean;stopped:boolean}>(`/orders/${id}/manual`,dto).then(r=>r.data),
  list: (q: OrdersQuery) =>
    http
      .get<Paginated<Order> & { totals?: OrderTotals }>('/orders', {
        params: orderParams(q)
      })
      .then(r => r.data),
  stats: () => http.get<OrderStats>('/orders/stats').then(r => r.data),
  get: (id: number) => http.get<Order>(`/orders/${id}`).then(r => r.data),
  update: (id: number, dto: UpdateOrderDto) => http.patch<Order>(`/orders/${id}`, dto).then(r => r.data),
  retry: (id: number, force = false, confirmNoOrder = false) =>
    http.post<Order>(`/orders/${id}/retry`, { force, confirmNoOrder }).then(r => r.data),
  /** Повторно загрузить заявку из CRM (даже если в CRM она не менялась) */
  resyncFromCrm: (id: number) =>
    http.post<{ outcome: string; itemsUpdated?: boolean; order: Order }>(`/orders/${id}/crm-resync`).then(r => r.data),
  /** ТТН не пришла вовремя - снова ждать её (hours не задан - «Ждать ТТН, часов» поставщика) */
  resumeTtnWait: (id: number, hours?: number) =>
    http.post<Order>(`/orders/${id}/ttn-wait`, { hours }).then(r => r.data),
  /** План для исполнителя; kind=STATUS / TTN - план проверки заказа у поставщика */
  plan: (id: number, kind?: MonitorKind) =>
    http.get<OrderPlan>(`/orders/${id}/plan`, { params: kind ? { kind } : undefined }).then(r => r.data),
  screenshots: (id: number) => http.get<OrderScreenshot[]>(`/orders/${id}/screenshots`).then(r => r.data),
  removeScreenshots: (id: number, ids: number[]) =>
    http.post<{ deleted: number; detached: number; failed: number[] }>(
      `/orders/${id}/screenshots/remove`, { ids }, { timeout: 90000 }
    ).then(r => r.data),
  /** Товар есть на нашем складе: отправка от поставщика (BAS) или со своего склада */
  decide: (id: number, dto: DecisionDto) => http.post<Order>(`/orders/${id}/decision`, dto).then(r => r.data),
  supplierCheck:(id:number)=>http.post<{queued:boolean;ttn:boolean;status:boolean;state?:Pick<Order,'supplierStatus'|'supplierTtnSeen'|'supplierStatusCheckError'|'supplierCanceledAt'>}>(`/orders/${id}/supplier-check`).then(r=>r.data),
  confirmSupplierTtn:(id:number,dto:{from:string|null;to:string;at:string})=>http.post(`/orders/${id}/confirm-supplier-ttn`,dto),
  recheckStock: (id: number) => http.post<Order>(`/orders/${id}/stock-check`).then(r => r.data),
  skipStockCheck: (id: number) => http.post<Order>(`/orders/${id}/stock-check/skip`).then(r => r.data),
  setCall: (id: number, dto: CallDto) => http.patch<Order>(`/orders/${id}/call`, dto).then(r => r.data),
  recheckBuyer: (id: number) => http.post<Order>(`/orders/${id}/buyer-check`).then(r => r.data),
  skipBuyerCheck: (id: number) => http.post<Order>(`/orders/${id}/buyer-check/skip`).then(r => r.data),
  // Для НП возможны два последовательных запроса по 30 секунд и сохранение в S3.
  fetchTtnFile: (id: number) =>
    http
      .post<Record<string, unknown> & { order: Order }>(`/orders/${id}/ttn-file/fetch`, undefined, { timeout: 90_000 })
      .then(r => r.data)
};

// ── Поставщики и шаблоны ───────────────────────────────────────────────────
export type CrmSite = { id: string; name: string; active: boolean; marketplace: string };
export type CrmMarket = { name: string; sites: string[]; suppliers: string[] };
export type MarketDirectory = { version: string | null; items: CrmMarket[] };
export type MarketChange =
  | { action: 'add'; name: string }
  | { action: 'rename'; previous: string; name: string }
  | { action: 'delete'; previous: string };
export const directoryApi = {
  get: () => http.get<MarketDirectory>('/crm/marketplaces').then(r => r.data),
  change: (change: MarketChange, version: string | null) =>
    http.put<MarketDirectory>('/crm/marketplaces', { ...change, version }).then(r => r.data)
};

export type SiteCatalog = { field: string; version: string | null; sites: CrmSite[] };
export const siteApi = {
  get: () => http.get<SiteCatalog>('/crm/sites').then(r => r.data),
  preview: () => http.post<Omit<SiteCatalog, 'version'>>('/crm/sites/import').then(r => r.data),
  save: (catalog: SiteCatalog) => http.put<SiteCatalog>('/crm/sites', catalog).then(r => r.data)
};

export type MarketplaceMapping = {
  fields: { site: string; promotion: string; externalId: string };
  promotions: string[];
  sites: { site: string; marketplace: string }[];
  links: { marketplace: string; supplierName: string; requireExternalId: boolean }[];
};

export const suppliersApi = {
  marketplace: (id: number) => http.get<MarketplaceMapping>(`/suppliers/${id}/marketplace`).then(r => r.data),
  saveMarketplace: (id: number, dto: Omit<MarketplaceMapping, 'fields'>) =>
    http.put(`/suppliers/${id}/marketplace`, dto),
  statusOptions: (supplierId?: number) =>
    http.get<{ id: number; name: string; supplierId: number; supplier: { name: string | null } }[]>(
      '/suppliers/status-options', { params: { supplierId } }
    ).then(r => r.data),
  list: (q: { status?: boolean; ttnMode?: SupplierTtnMode; search?: string } = {}) =>
    http.get<Supplier[]>('/suppliers', { params: cleanParams(q) }).then(r => r.data),
  get: (id: number) => http.get<Supplier>(`/suppliers/${id}`).then(r => r.data),
  create: (dto: SupplierDto) => http.post<Supplier>('/suppliers', dto).then(r => r.data),
  update: (id: number, dto: Partial<SupplierDto>) => http.patch<Supplier>(`/suppliers/${id}`, dto).then(r => r.data),
  setCredentials: (id: number, login: string, password: string) =>
    http.put(`/suppliers/${id}/credentials`, { login, password }).then(() => undefined),
  deleteCredentials: (id: number) => http.delete(`/suppliers/${id}/credentials`).then(() => undefined),
  setCookies: (id: number, cookies: unknown) => http.put(`/suppliers/${id}/cookies`, { cookies }).then(() => undefined),
  deleteCookies: (id: number) => http.delete(`/suppliers/${id}/cookies`).then(() => undefined),
  /** Баланс кабинета вручную (учёт баланса должен быть включён) */
  setBalance: (id: number, balance: number | string) =>
    http.put<Supplier>(`/suppliers/${id}/balance`, { balance }).then(r => r.data),
  /** Пауза выдачи заданий поставщика и снятие (в т.ч. авто-паузы после ошибок подряд) */
  pause: (id: number, reason?: string) => http.post<Supplier>(`/suppliers/${id}/pause`, { reason }).then(r => r.data),
  resume: (id: number) => http.post<Supplier>(`/suppliers/${id}/resume`).then(r => r.data),
  /** API поставщиков: адаптеры, токен, проверка подключения, проверка заказов сейчас */
  apiAdapters: () => http.get<SupplierApiAdapter[]>('/suppliers/api-adapters').then(r => r.data),
  setApiToken: (id: number, token: string) =>
    http.put<Supplier>(`/suppliers/${id}/api-token`, { token }).then(r => r.data),
  clearApiToken: (id: number) => http.delete<Supplier>(`/suppliers/${id}/api-token`).then(r => r.data),
  apiTest: (id: number) => http.post<SupplierApiTest>(`/suppliers/${id}/api/test`).then(r => r.data),
  apiCheck: (id: number) => http.post<SupplierApiRun>(`/suppliers/${id}/api/check`).then(r => r.data),
  /** Статусы заказа на сайте поставщика и сопоставление с нашими */
  statuses: (id: number) => http.get<SupplierStatus[]>(`/suppliers/${id}/statuses`).then(r => r.data),
  createStatus: (
    id: number,
    dto: {
      name: string;
      code?: string;
      crmStatusId?: number | null;
      canCancel?: boolean;
      isCancel?: boolean;
      isFinal?: boolean;
      color?: SupplierStatusColor | null;
    }
  ) => http.post<SupplierStatus>(`/suppliers/${id}/statuses`, dto).then(r => r.data),
  updateStatus: (
    id: number,
    statusId: number,
    dto: {
      name?: string;
      code?: string;
      crmStatusId?: number | null;
      canCancel?: boolean;
      isCancel?: boolean;
      isFinal?: boolean;
      color?: SupplierStatusColor | null;
    }
  ) => http.patch<SupplierStatus>(`/suppliers/${id}/statuses/${statusId}`, dto).then(r => r.data),
  deleteStatus: (id: number, statusId: number) =>
    http.delete(`/suppliers/${id}/statuses/${statusId}`).then(() => undefined),
  /** Статусы, которые бывают в API поставщика; заполнить ими список */
  knownStatuses: (id: number) => http.get<KnownSupplierStatus[]>(`/suppliers/${id}/statuses/known`).then(r => r.data),
  importStatuses: (id: number) => http.post<{ added: number }>(`/suppliers/${id}/statuses/import`).then(r => r.data)
};

/** Параметры запроса шаблона: вариант оформления или вид мониторинга */
const slotParams = (slot: TemplateSlot) =>
  isMonitorSlot(slot) ? { kind: slot, appliesTo: 'ALWAYS' } : { appliesTo: slot };

export const templatesApi = {
  meta: () => http.get<TemplatesMeta>('/templates/meta').then(r => r.data),
  variants: (supplierId: number) =>
    http.get<TemplateVariantsOverview>(`/suppliers/${supplierId}/template/variants`).then(r => r.data),
  get: (supplierId: number, slot: TemplateSlot) =>
    http.get<TemplateResponse>(`/suppliers/${supplierId}/template`, { params: slotParams(slot) }).then(r => r.data),
  save: (supplierId: number, slot: TemplateSlot, dto: SaveTemplateDto) =>
    http.put<TemplateResponse>(`/suppliers/${supplierId}/template`, { ...dto, ...slotParams(slot) }).then(r => r.data),
  /** Отключить вариант: задания пойдут по универсальному шаблону (версии остаются в истории) */
  deactivate: (supplierId: number, slot: TemplateSlot) =>
    http
      .delete(`/suppliers/${supplierId}/template/variants/${isMonitorSlot(slot) ? 'ALWAYS' : slot}`, {
        params: isMonitorSlot(slot) ? { kind: slot } : undefined
      })
      .then(() => undefined),
  versions: (supplierId: number, slot: TemplateSlot) =>
    http
      .get<TemplateVersion[]>(`/suppliers/${supplierId}/template/versions`, { params: slotParams(slot) })
      .then(r => r.data),
  activate: (supplierId: number, templateId: number) =>
    http.post(`/suppliers/${supplierId}/template/versions/${templateId}/activate`).then(() => undefined),
  /** Удалить версии (активные сервер пропускает) */
  deleteVersions: (supplierId: number, ids: number[]) =>
    http
      .post<{ deleted: number; skippedActive: number[] }>(`/suppliers/${supplierId}/template/versions/delete`, { ids })
      .then(r => r.data),
  /** Оставить в варианте активную и keepLast последних версий */
  cleanupVersions: (supplierId: number, keepLast: number, slot?: TemplateSlot) =>
    http
      .post<{ deleted: number }>(`/suppliers/${supplierId}/template/versions/cleanup`, {
        keepLast,
        ...(slot && slotParams(slot))
      })
      .then(r => r.data)
};

// ── Тикеты ─────────────────────────────────────────────────────────────────
export const ticketsApi = {
  bulk: (payload: { ids: number[] } & ({ action: 'DELETE' } | { action: 'STATUS'; status: TicketStatus })) =>
    http.post<{ count: number }>('/tickets/bulk', payload).then(r => r.data),
  list: (q: TicketsQuery) => {
    const csv = (v: string | string[] | undefined) => (Array.isArray(v) ? v.join(',') || undefined : v);
    return http
      .get<Paginated<Ticket>>('/tickets', {
        params: cleanParams({ ...q, status: csv(q.status), severity: csv(q.severity), kind: csv(q.kind) })
      })
      .then(r => r.data);
  },
  remove: (id: number) => http.delete(`/tickets/${id}`).then(() => undefined),
  kinds: () => http.get<TicketKind[]>('/tickets/kinds').then(r => r.data),
  setStatus: (id: number, status: TicketStatus) => http.patch<Ticket>(`/tickets/${id}`, { status }).then(r => r.data)
};

// ── API-ключи ──────────────────────────────────────────────────────────────
export const apiKeysApi = {
  list: (includeRevoked: boolean) => http.get<ApiKey[]>('/api-keys', { params: { includeRevoked } }).then(r => r.data),
  scopes: () => http.get<ApiKeyScope[]>('/api-keys/scopes').then(r => r.data),
  create: (dto: CreateApiKeyDto) => http.post<ApiKeyWithSecret>('/api-keys', dto).then(r => r.data),
  update: (id: number, dto: UpdateApiKeyDto) => http.patch<ApiKey>(`/api-keys/${id}`, dto).then(r => r.data),
  regenerate: (id: number) => http.post<ApiKeyWithSecret>(`/api-keys/${id}/regenerate`).then(r => r.data),
  revoke: (id: number) => http.delete(`/api-keys/${id}`).then(() => undefined)
};

// ── Пользователи ───────────────────────────────────────────────────────────
export const usersApi = {
  list: (search?: string) => http.get<User[]>('/users', { params: cleanParams({ search }) }).then(r => r.data),
  update: (id: number, dto: { role?: UserRole; isBanned?: boolean }) =>
    http.patch<User>(`/users/${id}`, dto).then(r => r.data),
  /** Создание пользователя - через регистрацию от имени ADMIN */
  create: (dto: { email: string; username: string; password: string; role: UserRole }) =>
    http.post<User>('/auth/register', dto).then(r => r.data)
};

// ── Настройки ──────────────────────────────────────────────────────────────
export const settingsApi = {
  get: () => http.get<Settings>('/settings').then(r => r.data),
  update: (patch: SettingsPatch) => http.patch<Settings>('/settings', patch).then(r => r.data),
  checklist: () => http.get<Checklist>('/settings/checklist').then(r => r.data)
};

// ── CRM ────────────────────────────────────────────────────────────────────
export const crmApi = {
  syncStatus: () => http.get<CrmSyncStatus>('/crm/sync/status').then(r => r.data),
  runSync: () => http.post<CrmSyncRunResult>('/crm/sync/run').then(r => r.data),
  updateSyncSettings: (dto: CrmSyncSettingsDto) =>
    http.patch<CrmSyncStatus>('/crm/sync/settings', dto).then(r => r.data),
  test: () => http.get<Record<string, unknown>>('/crm/sync/test').then(r => r.data),
  outbox: (q: { status?: OutboxStatus; orderId?: number; page?: number; limit?: number }) =>
    http.get<OutboxPage>('/crm/outbox', { params: cleanParams(q) }).then(r => r.data),
  retryOutbox: (id: number) => http.post(`/crm/outbox/${id}/retry`).then(() => undefined),
  flushOutbox: () => http.post<Record<string, unknown>>('/crm/outbox/flush').then(r => r.data),
  /** Записать в CRM заново ID автозаказа, статус автозаказа и ТТН по всем заданиям */
  resendAll: () =>
    http
      .post<{ orders: number; taskIds: number; ttns: number; statusesQueued: number }>('/crm/outbox/resend-all')
      .then(r => r.data),
  taskStatuses: () => http.get<CrmTaskStatuses>('/crm/task-statuses').then(r => r.data),
  refusalsStatus: () => http.get<RefusalsStatus>('/crm/refusals/status').then(r => r.data),
  runRefusals: () => http.post<Record<string, unknown>>('/crm/refusals/run').then(r => r.data),
  importDictionaries: (what?: CrmDictionary[]) =>
    http.post<DictionaryImportResult>('/crm/dictionaries/import', what ? { what } : {}).then(r => r.data)
};

// ── Файлы, справочники, Telegram ───────────────────────────────────────────
export const filesApi = {
  list: (q: { kind?: FileKind; page?: number; limit?: number }) =>
    http.get<Paginated<StoredFile>>('/files', { params: cleanParams(q) }).then(r => r.data),
  upload: (file: File, kind: FileKind) => {
    const form = new FormData();
    form.append('file', file);
    form.append('kind', kind);
    return http.post<StoredFile>('/files', form).then(r => r.data);
  },
  remove: (id: number) => http.delete(`/files/${id}`).then(() => undefined),
  /** Ротация скриншотов: сколько удалит (можно с несохранёнными настройками) и запуск вручную */
  rotationPreview: (rotation?: ScreenshotRotation) =>
    http.post<RotationPreview>('/files/rotation/preview', { rotation }).then(r => r.data),
  rotationRun: () =>
    http.post<{ deleted: number; bytes: number; failed: number }>('/files/rotation/run').then(r => r.data)
};

/** ИИ-помощник для шаблонов (ответ может идти до пары минут) */
export const aiApi = {
  status: () => http.get<AiStatus>('/ai/status').then(r => r.data),
  assist: (body: AiAssistRequest) =>
    http.post<AiAssistResponse>('/ai/template-assist', body, { timeout: 300_000 }).then(r => r.data)
};

/** Сервисные заявки: создать заявку в CRM по расписанию */
export const serviceOrdersApi = {
  list: () => http.get<ServiceOrdersList>('/service-orders').then(r => r.data),
  create: (dto: ServiceOrderTaskDto) => http.post<ServiceOrderTask>('/service-orders', dto).then(r => r.data),
  update: (id: number, dto: Partial<ServiceOrderTaskDto>) =>
    http.patch<ServiceOrderTask>(`/service-orders/${id}`, dto).then(r => r.data),
  remove: (id: number) => http.delete(`/service-orders/${id}`).then(() => undefined),
  run: (id: number) =>
    http
      .post<{ ok: boolean; crmOrderId: string | null; error: string | null }>(`/service-orders/${id}/run`)
      .then(r => r.data),
  runs: (id: number) => http.get<ServiceOrderRun[]>(`/service-orders/${id}/runs`).then(r => r.data),
  resolve: (items: ServiceOrderItem[]) =>
    http.post<ResolvedServiceItem[]>('/service-orders/resolve', { items }).then(r => r.data)
};

export const dictionariesApi = {
  deliveryMethods: () => http.get<DictionaryItem[]>('/delivery-methods').then(r => r.data),
  /** Ссылка на PDF ТТН способа доставки ({base}, {ttn}); null - по умолчанию */
  setDeliveryPdf: (id: number, body: { ttnPdfUrl: string | null; ttnPdfCode: string | null }) =>
    http.patch<DictionaryItem>(`/delivery-methods/${id}`, body).then(r => r.data),
  paymentMethods: () => http.get<DictionaryItem[]>('/payment-methods').then(r => r.data)
};

/** Аналитика за период и обзвон покупателей */
export const analyticsApi = {
  summary: (q: PeriodQuery) =>
    http.get<AnalyticsSummary>('/analytics/summary', { params: cleanParams(q) }).then(r => r.data),
  calls: (q: CallListQuery) =>
    http
      .get<Paginated<CallRow>>('/analytics/calls', {
        params: cleanParams({ ...q, callStatus: q.callStatus?.length ? q.callStatus.join(',') : undefined })
      })
      .then(r => r.data),
  /** CSV для обзвона (Excel открывает сразу) */
  callsCsv: (q: CallListQuery) =>
    http
      .get<Blob>('/analytics/calls.csv', {
        params: cleanParams({
          ...q,
          page: undefined,
          limit: undefined,
          callStatus: q.callStatus?.length ? q.callStatus.join(',') : undefined
        }),
        responseType: 'blob'
      })
      .then(r => r.data)
};

/** BlackBox: чёрный список покупателей */
export const blackboxApi = {
  status: () => http.get<BlackboxStatus>('/blackbox/status').then(r => r.data),
  test: (phone: string, useCache = true) =>
    http.post<BlackboxTestResult>('/blackbox/test', { phone, useCache }).then(r => r.data),
  run: () => http.post<{ checked: number }>('/blackbox/run').then(r => r.data),
  /** Черновик отзыва из данных заказа */
  reportDraft: (orderId: number) =>
    http.get<BlackboxReportDraft>(`/blackbox/reports/draft/${orderId}`).then(r => r.data),
  /** Отправить отзыв о покупателе (API v2) */
  sendReport: (dto: BlackboxReportDto) => http.post<BlackboxReportRow>('/blackbox/reports', dto).then(r => r.data),
  reports: (q: { orderId?: number; limit?: number } = {}) =>
    http.get<BlackboxReportRow[]>('/blackbox/reports', { params: cleanParams(q) }).then(r => r.data)
};

export const productLookupApi = {
  status: () => http.get<ProductLookupStatus>('/product-lookup/status').then(r => r.data),
  test: (q: string[]) => http.post<ProductLookupTestRow[]>('/product-lookup/test', { q }).then(r => r.data),
  run: () => http.post<{ checked: number }>('/product-lookup/run').then(r => r.data)
};

export const telegramApi = {
  configure: (settings: Partial<Pick<TelegramLink, 'notify' | 'minSeverity' | 'mutedKinds'>>) =>
    http.patch<TelegramLink>('/telegram/me', settings).then(r => r.data),
  me: () => http.get<TelegramLink | null>('/telegram/me').then(r => r.data),
  unlinkMe: () => http.delete('/telegram/me').then(() => undefined),
  createLinkCode: () => http.post<TelegramLinkCode>('/telegram/link-code').then(r => r.data),
  links: () => http.get<TelegramLink[]>('/telegram/links').then(r => r.data),
  unlink: (id: number) => http.delete(`/telegram/links/${id}`).then(() => undefined)
};

/** Справочник отделений Новой почты */
export const novaposhtaApi = {
  status: () => http.get<NpStatus>('/novaposhta/status').then(r => r.data),
  sync: () => http.post<{ started: boolean }>('/novaposhta/sync').then(r => r.data),
  search: (q: string) => http.get<NpWarehouseRow[]>('/novaposhta/warehouses', { params: { q } }).then(r => r.data)
};
