/**
 * Типы ответов API. Сверены с реальными ответами бэкенда (docs/API.md).
 * Даты приходят строками ISO 8601, суммы (Decimal) - строками: "1250.00".
 */

export type ISODate = string;
export type DecimalString = string;

export interface Paginated<T> {
  items: T[];
  total: number;
  page: number;
  limit: number;
}

// ── Пользователи и авторизация ─────────────────────────────────────────────
export type UserRole = 'ADMIN' | 'OPERATOR';

export interface User {
  id: number;
  email: string;
  username: string;
  role: UserRole;
  isBanned: boolean;
  twoFactorEnabled: boolean;
  lastLoginAt: ISODate | null;
  createdAt: ISODate;
  updatedAt: ISODate;
}

export interface AuthSession {
  accessToken: string;
  tokenType: 'Bearer';
  expiresIn: string;
  user: User;
}

export interface TwoFactorChallenge {
  twoFactorRequired: true;
  challengeToken: string;
}

export type LoginResponse = AuthSession | TwoFactorChallenge;

export interface TwoFactorSetup {
  secret: string;
  otpauthUrl: string;
}

export interface UserSession {
  id: number;
  familyId: string;
  ip: string | null;
  userAgent: string | null;
  createdAt: ISODate;
  expiresAt: ISODate;
}

// ── Задания (заявки) ───────────────────────────────────────────────────────
export const TASK_STATUSES = [
  'NEW',
  'AWAITING_DECISION',
  'PROCESSING',
  'WAITING_TTN',
  'COMPLETED',
  'OWN_STOCK',
  'FAILED',
  'CANCELED'
] as const;
export type TaskStatus = (typeof TASK_STATUSES)[number] | 'TTN_RECEIVED'; // Старые записи

export type FailReason =
  | 'OUT_OF_STOCK'
  | 'PRICE_CHANGED'
  | 'AUTH_FAILED'
  | 'SITE_CHANGED'
  | 'TTN_TIMEOUT'
  | 'MARKETPLACE_FAILED'
  | 'NO_RESPONSE'
  | 'CART_MISMATCH'
  | 'PAYMENT_METHOD_MISMATCH'
  | 'ABORTED'
  | 'OTHER';

export type RefusalStage = 'BEFORE_SUPPLIER' | 'DURING_PLACEMENT' | 'AFTER_SUPPLIER' | 'AFTER_TTN';
export type OrderTtnMode = 'SUPPLIER_TTN' | 'OWN_TTN';
export type SupplierTtnMode = 'SUPPLIER_TTN' | 'OWN_TTN' | 'BOTH';

export interface SupplierShort {
  id: number;
  name: string;
  code: string | null;
  crmId: number | null;
  ttnMode: SupplierTtnMode;
  ttnFileRequired: boolean;
}

export interface NamedRef {
  id: number;
  name: string;
}

export interface Product {
  id: number;
  name: string;
  model: string | null;
  article: string | null;
  crmId: string | null;
  supplierId: number | null;
  price: DecimalString | null;
  isActive: boolean;
  createdAt: ISODate;
}

/** Результат поиска позиции в базе товаров (плагин OpenCart) */
export type BaseStatus = 'FOUND' | 'NOT_FOUND' | 'AMBIGUOUS';

export interface BaseCandidate {
  productId: number;
  sku: string | null;
  model: string | null;
  name: string | null;
  ownStock: number | null;
  supplierStock?: number | null;
  active: boolean;
}

export interface OrderItem {
  id: number;
  quantity: number;
  price: DecimalString | null;
  /** Скидка на позицию из CRM в деньгах (отрицательная - наценка) и сумма позиции со скидкой */
  discount?: DecimalString | null;
  lineTotal?: DecimalString | null;
  name: string | null;
  sku: string | null;
  variant: string | null;
  skipTtn: boolean;
  supplierIssue: string | null;
  supplierPrice: DecimalString | null;
  purchasePrice?: DecimalString | null;
  productId: number | null;
  product: Product | null;
  /** null - проверка по базе выключена или ещё не было */
  baseStatus: BaseStatus | null;
  baseProductId: number | null;
  /** Верный артикул из базы - по нему BAS ищет товар у поставщика */
  baseSku: string | null;
  baseModel: string | null;
  baseName: string | null;
  /** Остаток на нашем складе */
  ownStockQty: number | null;
  /** Наличие у поставщика по базе товаров - для информации, на решение не влияет */
  supplierStockQty: number | null;
  baseCandidates: BaseCandidate[] | null;
  baseCheckedAt: ISODate | null;
}

export type FulfillmentSource = 'SUPPLIER' | 'OWN_STOCK';

export type SupplierTtnReview = { reason?:string; automatic?:boolean; from:string|null; to:string; at:ISODate; carrier:string };
export type TtnChange = 'REVIEW'|'PENDING'|'MANUAL'|'AUTO'|'NEW'|'NONE';
export interface Order {
  ttnChange?:TtnChange;
  supplierCheck?:{api:boolean;ttn:boolean;status:boolean;busy:boolean}|null;
  supplierTtnCheckedAt?:ISODate|null;
  supplierStatusCheckedAt?:ISODate|null;
  supplierTtnSeen?:string|null;
  supplierTtnReview?:SupplierTtnReview|null;
  supplierTtnAccepted?:(SupplierTtnReview & {confirmedAt:ISODate})|null;
  autoTtnWrite?:{status:string}|null;
  ttnWriteState?:string|null;
  ttnConfirmEnabled?:boolean;
  manualTtnCheck?:boolean;
  manualStatusCheck?:boolean;
  supplierStatusCheckError?:string|null;
  supplierTtnCheckError?:string|null;
  id: number;
  originalId: string;
  supplierOrderId: string | null;
  deliveryNumber: string | null;
  status: string;
  taskStatus: TaskStatus;
  attempts: number;
  errorMessage: string | null;
  failReason: FailReason | null;
  /** Неизвестно, оформлен ли заказ у поставщика: возврат в очередь - после подтверждения «заказа нет» (confirmNoOrder) */
  placementUncertain: boolean;
  /** Повтор после временной ошибки исполнителя - не раньше (до этого задание исполнителю не выдаётся) */
  retryAt: ISODate | null;
  crmTaskStatus: string | null;
  autoOrderStatusCode?: string;
  autoOrderStatusText?: string;
  crmStatusName?: string | null;
  crmRefusal?: boolean;
  refusalShipment?: 'BEFORE' | 'AFTER' | 'UNKNOWN' | null;
  refusalManualBy?: number | null;
  shipmentKnown?: boolean;
  shipmentConfirmedAt?: ISODate | null;
  manualTaskChange?: {action?: 'LINK'; from: TaskStatus; to: TaskStatus; userId:number; at:ISODate} | null;
  cancellationState?: string | null;
  crmWriteEnabled?: boolean;
  crmWriteState?: string | null;
  pendingCrmStatus?: number | null;
  crmOptions?: {id:number;name:string;refusal:boolean}[];
  refusedAt: ISODate | null;
  refusalStage: RefusalStage | null;
  rejectionReasonId: number | null;
  lockedBy: string | null;
  lockedAt: ISODate | null;
  canceledBy: string | null;
  supplierManual: boolean;
  dataIssue: string | null;
  placedAt: ISODate | null;
  ttnDeadline: ISODate | null;
  /** Мониторинг у поставщика: последний статус, когда сменился, отмена поставщиком */
  supplierStatus?: string | null;
  supplierStatusAt?: ISODate | null;
  supplierCanceledAt?: ISODate | null;
  /** Цвет статуса у поставщика (выбранный или авто: отмена красный, конечный зелёный, остальные синий) */
  supplierStatusColor?: string | null;
  ttnFileUrl: string | null;
  ttnFileKey: string | null;
  ttnMode: OrderTtnMode | null;
  crmSupplierTtn: boolean | null;
  ttnFileRequired: boolean;
  ttnPdfAttempts: number;
  ttnPdfNextAt: ISODate | null;
  ttnPdfLastError: string | null;
  crmStatusId: number | null;
  autoOrder: boolean;
  recipientName: string | null;
  recipientPhone: string | null;
  deliveryCity: string | null;
  deliveryAddress: string | null;
  deliveryBranch: string | null;
  /** BRANCH - отделение, DOORS - адресная (курьер), POSTOMAT - почтомат */
  deliveryKind?: 'BRANCH' | 'DOORS' | 'POSTOMAT' | null;
  deliveryStreet?: string | null;
  deliveryHouse?: string | null;
  deliveryFlat?: string | null;
  deliveryProvider: string | null;
  paymentAmount: DecimalString | null;
  prepaymentAmount: DecimalString | null;
  comment: string | null;
  /** «Коментар для постачальника» из CRM: заполнен - уходит поставщику вместо вариантов и шаблона */
  supplierComment: string | null;
  crmOrderTime: ISODate | null;
  crmUpdatedAt: ISODate | null;
  syncedAt: ISODate | null;
  createdAt: ISODate;
  updatedAt: ISODate;
  /** Проверка по базе товаров: пока null (и проверка включена) - BAS задание не получает */
  stockCheckedAt: ISODate | null;
  stockCheckAttempts: number;
  stockCheckNextAt: ISODate | null;
  stockCheckError: string | null;
  /** Откуда отправка - решение оператора */
  fulfillment: FulfillmentSource | null;
  decidedBy: string | null;
  decidedAt: ISODate | null;
  /** Почему задание ждёт решения (AWAITING_DECISION): товар на нашем складе и/или покупатель в BlackBox */
  decisionReasons: DecisionReason[];
  /** Ждёт выбора поставщика (SUPPLIER_CHOICE): поставщики из базы товаров с их товарами; иначе null (только в карточке) */
  supplierCandidates?: SupplierCandidate[] | null;
  /** Проверка покупателя в BlackBox: пока null (и проверка включена) - BAS задание не получает */
  buyerCheckedAt: ISODate | null;
  buyerCheckAttempts: number;
  buyerCheckNextAt: ISODate | null;
  buyerCheckError: string | null;
  buyerRisk: BuyerRisk | null;
  /** Отчёт BlackBox (ФИО, невыкупы) - только в карточке задания, в списке null */
  buyerReport: BuyerReport | null;
  /** Обзвон покупателя: причина, статус звонка, заметка */
  callReason: CallReason | null;
  callStatus: CallStatus | null;
  callNote: string | null;
  callMarkedAt: ISODate | null;
  callUpdatedAt: ISODate | null;
  callUpdatedBy: string | null;
  /** Исход после отправки: DELIVERED - покупатель забрал, RETURNED - возврат (по статусу заявки в CRM) */
  outcome: 'DELIVERED' | 'RETURNED' | null;
  outcomeAt: ISODate | null;
  /** Значения от исполнителя (переменные шаблона с report=true): {"cartCount": 5} */
  basVars: Record<string, string | number | boolean | null> | null;
  /** Что BAS делает сейчас (из heartbeat) */
  basStep: string | null;
  basStepAt: ISODate | null;
  /** Списано с баланса у поставщика за этот заказ и баланс после (от исполнителя); Decimal строкой */
  supplierCharged: string | null;
  supplierBalance: string | null;
  /** Сколько скриншотов BAS сохранено по заданию (после ротации - сколько осталось) */
  screenshotCount: number;
  supplierId: number | null;
  supplier: SupplierShort | null;
  paymentMethod: NamedRef | null;
  deliveryMethod: NamedRef | null;
  items: OrderItem[];
  customer: { first_name: string | null; last_name: string | null; phone: string | null } | null;
  blockedReason?: string | null;
  balanceWait?: string | null;
  ttnFileDownloadUrl?: string | null;
  /** Мониторинг статуса у поставщика (только в карточке задания): проверяется ли, как и когда, или почему нет */
  statusMonitor?: {
    state: 'PLANNED' | 'DONE' | 'OFF';
    via: 'API' | 'TEMPLATE' | null;
    nextAt: ISODate | null;
    /** Время проверки уже наступило */
    dueNow: boolean;
    reason: string | null;
  } | null;
}

export interface OrderTotals {
  sales: DecimalString | null;
  purchase: DecimalString | null;
  profit: DecimalString | null;
  payable: DecimalString | null;
  unconfirmed: DecimalString | null;
  unconfirmedCount: number;
  missingSales: number;
  missingPurchase: number;
  missingProfit: number;
  missingPayment: number;
}

export interface OrdersQuery {
  ttnChange?:TtnChange|'ANY';
  includeTotals?: boolean;
  deliveryMethodIds?: number[];
  paymentMethodIds?: number[];
  supplierStatusIds?: number[];
  taskStatus?: (TaskStatus | 'WAITING_TOP_UP' | 'REFUSED')[];
  supplierId?: number;
  autoOrder?: boolean;
  search?: string;
  createdFrom?: string;
  createdTo?: string;
  page?: number;
  limit?: number;
}

export type OrderStats = Partial<Record<TaskStatus, number>>;

export interface UpdateOrderDto {
  supplierId?: number | null;
  supplierAuto?: true;
  taskStatus?: 'NEW' | 'CANCELED';
  deliveryNumber?: string | null;
  force?: boolean;
  ttnMode?: OrderTtnMode;
  ttnFileRequired?: boolean;
  skipTtnItemIds?: number[];
}

export interface OrderPlan {
  orderId: number;
  crmId: string;
  supplier: SupplierShort | null;
  ttnMode: OrderTtnMode | null;
  ttnFileRequired: boolean;
  ttnPolicy: string;
  template: {
    id: number;
    name: string;
    version: number;
    appliesTo?: TemplateVariant;
    kind?: 'ORDER' | MonitorKind;
  } | null;
  /** ORDER - оформление; STATUS / TTN - проверка заказа у поставщика */
  kind?: 'ORDER' | MonitorKind;
  comment: string | null;
  /** Откуда комментарий: CRM - колонка заявки, VARIANT - вариант по кругу, TEMPLATE - шаблон */
  commentSource?: 'CRM' | 'VARIANT' | 'TEMPLATE' | null;
  /** Номер варианта комментария (с 1), если они чередуются; pending - ещё не закреплён за заданием */
  commentVariant?: { number: number; of: number; pending: boolean } | null;
  search: {
    startUrl: string | null;
    items: {
      itemId: number;
      name: string | null;
      sku: string | null;
      variant: string | null;
      /** Количество и цена продажи за 1 шт. (как в заявке CRM); total = цена × количество */
      quantity: number;
      price: string;
      total: string;
      /** Скидка на позицию из CRM в деньгах (price и total - уже со скидкой) */
      discount?: string;
      query: string;
      url: string | null;
    }[];
  };
  pages: {
    name: string;
    pageType: string;
    steps: { name: string; action: string; selector: string; value?: unknown }[];
  }[];
  popups: unknown[];
  warnings: string[];
  ok: boolean;
}

// ── Поставщики и шаблоны ───────────────────────────────────────────────────
export interface Supplier {
  id: number;
  name: string;
  code: string | null;
  ttnMode: SupplierTtnMode;
  ttnFileRequired: boolean;
  siteUrl: string | null;
  loginUrl: string | null;
  cookiesUpdatedAt: ISODate | null;
  createdAt: ISODate;
  status: boolean;
  ttnPolicy: string;
  hasCredentials: boolean;
  hasCookies: boolean;
  /** Приставка артикула в нашей базе, которой нет у поставщика: «(OD)». Несколько - через запятую */
  skuSuffix: string | null;
  /** ID поставщика в базе товаров (supplier_id товара): по нему проверка по базе назначает поставщика задания */
  lookupSupplierId: number | null;
  paymentMode: SupplierPaymentMode;
  paymentTicketExclusions: string[];
  paymentNote: string | null;
  /** Вести баланс кабинета: BAS присылает баланс и списания */
  trackBalance: boolean;
  checkCrmBeforeSubmit: boolean;
  codBalanceRequired: boolean | null;
  codPaymentCrmIds: number[];
  balanceFreshMin: number;
  balanceRetryMin: number;
  mutedBalanceAlerts: string[];
  balanceAlertThreshold: string | null;
  /** Последний баланс от исполнителя (Decimal строкой) и когда прочитан */
  balance: string | null;
  balanceAt: ISODate | null;
  /** Списано за 30 дней (только при trackBalance; в списке поставщиков) */
  charged30d?: { amount: string | number; orders: number } | null;
  /** Варианты комментария поставщику; при commentRotate чередуются по кругу вместо комментария шаблона */
  commentVariants: string[];
  commentRotate: boolean;
  commentCursor: number;
  /** Авто-пауза после стольких ошибок оформления подряд (null - выключено), текущая серия, пауза */
  failStreakLimit: number | null;
  failStreak: number;
  pausedAt: ISODate | null;
  pauseReason: string | null;
  /** Мониторинг у поставщика */
  statusCheckIntervalMin: number;
  ttnReplacementMode: 'MANUAL'|'AUTO'|'UNTIL_STATUS';
  ttnStopKeys: string[];
  ttnStopCrmIds: number[];
  statusCheckDays: number;
  ttnCheckIntervalMin: number;
  ttnWaitHours: number;
  /** API поставщика: ключ адаптера, есть ли токен, проверять ли статус и ТТН через API, последний результат */
  apiProvider: string | null;
  hasApiToken: boolean;
  apiMonitor: boolean;
  apiLastOkAt: ISODate | null;
  apiLastError: string | null;
  apiLastErrorAt: ISODate | null;
}

/** Поддерживаемое API поставщика (адаптер на сервере) */
export interface SupplierApiAdapter {
  key: string;
  label: string;
  maxBatch: number;
}

/** Цвета статуса поставщика в панели */
export const SUPPLIER_STATUS_COLORS = ['red', 'orange', 'yellow', 'teal', 'blue', 'violet', 'gray'] as const;
export type SupplierStatusColor = (typeof SUPPLIER_STATUS_COLORS)[number];

/** Статус, который бывает в API поставщика */
export interface KnownSupplierStatus {
  code: string;
  label: string;
  isCancel?: boolean;
  isFinal?: boolean;
}

/** Результат «Проверить подключение» */
export interface SupplierApiTest {
  ok: boolean;
  error?: string;
  sampleId?: string;
  sample?: { status: string | null; ttn: string | null } | null;
  notFound?: boolean;
}

/** Результат «Проверить сейчас» */
export interface SupplierApiRun {
  supplierId: number;
  checked: number;
  ttn: number;
  statusChanged: number;
  canceled: number;
  notFound: string[];
  badIds: string[];
  error?: string;
}

/** Статус заказа на сайте поставщика и его сопоставление с нашим */
export interface SupplierStatus {
  id: number;
  supplierId: number;
  /** Название для людей (можно переименовать) */
  name: string;
  /** Значение, как его отдаёт API или сайт - по нему статус узнаётся */
  code: string;
  /** Цвет в панели; null - авто */
  color: SupplierStatusColor | null;
  key: string;
  crmStatusId: number | null;
  cancellationBlocked: boolean;
  canCancel: boolean;
  isCancel: boolean;
  isFinal: boolean;
  seenCount: number;
  lastSeenAt: ISODate | null;
  createdAt: ISODate;
  /** Сколько заказов сейчас в этом статусе (по последней проверке) */
  ordersNow: number;
}

/** Оплата поставщику: не платим при заказе / с баланса / по реквизитам */
export type SupplierPaymentMode = 'NONE' | 'BALANCE' | 'REQUISITES';

export interface SupplierDto {
  name: string;
  code?: string | null;
  ttnMode?: SupplierTtnMode;
  ttnFileRequired?: boolean;
  siteUrl?: string | null;
  loginUrl?: string | null;
  skuSuffix?: string | null;
  lookupSupplierId?: number | null;
  paymentMode?: SupplierPaymentMode;
  paymentTicketExclusions?: string[];
  paymentNote?: string | null;
  trackBalance?: boolean;
  checkCrmBeforeSubmit?: boolean;
  codBalanceRequired?: boolean | null;
  codPaymentCrmIds?: number[];
  balanceFreshMin?: number;
  balanceRetryMin?: number;
  mutedBalanceAlerts?: string[];
  balanceAlertThreshold?: number | null;
  commentVariants?: string[];
  commentRotate?: boolean;
  failStreakLimit?: number | null;
  statusCheckIntervalMin?: number;
  ttnReplacementMode?: 'MANUAL'|'AUTO'|'UNTIL_STATUS';
  ttnStopKeys?: string[];
  ttnStopCrmIds?: number[];
  statusCheckDays?: number;
  ttnCheckIntervalMin?: number;
  ttnWaitHours?: number;
  apiProvider?: string | null;
  apiMonitor?: boolean;
  status?: boolean;
}

export type StepAction =
  | 'FILL'
  | 'SELECT'
  | 'CLICK'
  | 'UPLOAD'
  | 'CHECK'
  | 'WAIT_FOR'
  | 'READ'
  | 'COUNT'
  | 'REPEAT'
  | 'IF'
  | 'FOR_EACH_ITEM'
  | 'VERIFY_CART';
/** Скриншот шага: до / после выполнения */
export type StepScreenshot = 'NONE' | 'BEFORE' | 'AFTER' | 'BOTH';
export type StepCondition = 'ALWAYS' | 'OWN_TTN' | 'OWN_TTN_FILE' | 'SUPPLIER_TTN';
export type SelectorType = 'CSS' | 'XPATH';

/** Вариант шаблона: ALWAYS - универсальный, остальные - отдельный сценарий под вариант отправки */
export const TEMPLATE_VARIANTS = ['ALWAYS', 'OWN_TTN', 'OWN_TTN_FILE', 'SUPPLIER_TTN'] as const;
export type TemplateVariant = (typeof TEMPLATE_VARIANTS)[number];
/** Шаблоны мониторинга заказа у поставщика: статус заказа и ожидание ТТН */
export const MONITOR_KINDS = ['STATUS', 'TTN', 'CANCEL'] as const;
export type MonitorKind = (typeof MONITOR_KINDS)[number];
/** Слот шаблона в панели: вариант оформления или вид мониторинга */
export type TemplateSlot = TemplateVariant | MonitorKind;
export const isMonitorSlot = (s: TemplateSlot): s is MonitorKind => (MONITOR_KINDS as readonly string[]).includes(s);

export interface TemplateStep {
  name: string;
  fieldKey?: string;
  action: StepAction;
  selectorType: SelectorType;
  selector: string;
  valueSource?: string;
  value?: string;
  options?: Record<string, unknown>;
  condition: StepCondition;
  required: boolean;
  waitAfterMs: number;
  timeoutMs: number;
  /** Пауза перед шагом, мс (по умолчанию 0) */
  waitBeforeMs?: number;
  /** Сколько раз пробовать выполнить шаг (по умолчанию 1) и пауза между попытками, мс (1000) */
  attempts?: number;
  retryDelayMs?: number;
  screenshot?: StepScreenshot;
  description?: string;
  /** Вложенные шаги блока (REPEAT / IF / FOR_EACH_ITEM) */
  steps?: TemplateStep[];
}

export interface TemplateForm {
  name: string;
  pageType: string;
  urlPattern?: string;
  condition: StepCondition;
  description?: string;
  steps: TemplateStep[];
}

export interface TemplatePopup {
  name: string;
  selectorType: SelectorType;
  selector: string;
  closeSelector?: string;
  closeKey?: string;
  pageTypes: string[];
  /** Пауза после закрытия окна, мс */
  waitAfterMs: number;
  /** Сколько ждать появления окна после открытия страницы, мс (0 - только проверить, видно ли сейчас) */
  appearTimeoutMs?: number;
  description?: string;
}

/** Тело PUT /suppliers/:id/template */
export interface SaveTemplateDto {
  requiresBalance?: boolean;
  appliesTo?: TemplateVariant;
  name?: string;
  commentTemplate?: string | null;
  searchStartUrl?: string | null;
  searchUrlTemplate?: string | null;
  searchQueryTemplate?: string | null;
  forms: TemplateForm[];
  popups: TemplatePopup[];
}

/** Ответ GET: те же поля + служебные (id, sortOrder, null вместо отсутствующих значений) */
/** Как поле хранится в БД: необязательные поля приходят как null */
type Stored<T> = { [K in keyof T]-?: undefined extends T[K] ? Exclude<T[K], undefined> | null : T[K] };
export interface StoredTemplate {
  kind?: MonitorKind | 'ORDER';
  requiresBalance?: boolean;
  id: number;
  name: string;
  supplierId: number;
  version: number;
  isActive: boolean;
  appliesTo: TemplateVariant;
  commentTemplate: string | null;
  searchStartUrl: string | null;
  searchUrlTemplate: string | null;
  searchQueryTemplate: string | null;
  createdById: number | null;
  createdAt: ISODate;
  forms: (Omit<Stored<TemplateForm>, 'steps'> & {
    id: number;
    sortOrder: number;
    steps: StoredStep[];
  })[];
  popups: (Stored<TemplatePopup> & { id: number })[];
}

/** Шаг из GET: служебные поля БД, вложенные шаги блока - тоже в формате БД */
export type StoredStep = Omit<Stored<TemplateStep>, 'steps'> & {
  id: number;
  sortOrder: number;
  parentId: number | null;
  steps?: StoredStep[];
};

export interface TemplateResponse {
  appliesTo: TemplateVariant;
  template: StoredTemplate | null;
  warnings: string[];
}

/** GET /suppliers/:id/template/variants - какие шаблоны есть и какой получит BAS в каждом варианте отправки */
export interface TemplateVariantsOverview {
  ttnMode: SupplierTtnMode;
  ttnFileRequired: boolean;
  variants: {
    appliesTo: TemplateVariant;
    label: string;
    template: { id: number; name: string; version: number; createdAt: ISODate } | null;
    usedFor: string[];
  }[];
  /** Шаблоны мониторинга (статус заказа, ожидание ТТН) */
  monitors: {
    kind: MonitorKind;
    label: string;
    template: { id: number; name: string; version: number; createdAt: ISODate } | null;
    warnings: string[];
  }[];
  coverage: {
    mode: OrderTtnMode;
    fileRequired: boolean;
    label: string;
    template: { id: number; name: string; version: number; appliesTo: TemplateVariant } | null;
  }[];
  warnings: string[];
}

export interface TemplateVersion {
  id: number;
  name: string;
  appliesTo: TemplateVariant;
  version: number;
  isActive: boolean;
  createdAt: ISODate;
  createdById: number | null;
  _count: { supplierForms: number; popups: number };
}

export interface LabeledKey {
  key: string;
  label: string;
}
export interface TemplatesMeta {
  pageTypes: LabeledKey[];
  actions: LabeledKey[];
  conditions: LabeledKey[];
  /** Скриншот шага: NONE / BEFORE / AFTER / BOTH */
  screenshots?: LabeledKey[];
  selectorTypes: SelectorType[];
  valueSources: (LabeledKey & { scope: string; example?: string })[];
  phoneFormats: string[];
  popupCloseKeys: string[];
}

// ── Тикеты ─────────────────────────────────────────────────────────────────
export type TicketStatus = 'OPEN' | 'PROCESSING' | 'CLOSE';
export type TicketSeverity = 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL';
export type TicketSource = 'PANEL' | 'BAS' | 'BACKEND';

export interface TicketScreenshot {
  id: number;
  url: string;
  name: string;
  originalName: string;
  storageKey: string | null;
}

export interface Ticket {
  id: number;
  title: string;
  /** Так называется поле в БД (исторически) - это текст тикета */
  massage: string | null;
  source: TicketSource;
  severity: TicketSeverity;
  status: TicketStatus;
  createdAt: ISODate;
  resolvedAt: ISODate | null;
  dedupeKey: string | null;
  orderId: number | null;
  screenshot: TicketScreenshot[];
  order: {
    id: number;
    originalId: string;
    taskStatus?: TaskStatus;
    supplier?: { id: number; name: string | null } | null;
  } | null;
}

/** Тип проблемы тикета (GET /tickets/kinds) */
export interface TicketKind {
  key: string;
  label: string;
}

export interface TicketsQuery {
  /** Один или несколько (уходит через запятую) */
  status?: TicketStatus | TicketStatus[];
  severity?: TicketSeverity | TicketSeverity[];
  source?: TicketSource;
  orderId?: number;
  /** Номер заявки в CRM */
  crmId?: string;
  hasOrder?: 'yes' | 'no';
  supplierId?: number;
  kind?: string[];
  search?: string;
  createdFrom?: string;
  createdTo?: string;
  page?: number;
  limit?: number;
}

// ── API-ключи ──────────────────────────────────────────────────────────────
export interface ApiKey {
  id: number;
  name: string;
  description: string | null;
  prefix: string;
  scopes: string[];
  allowedIps: string[];
  rateLimitPerMinute: number | null;
  isActive: boolean;
  expiresAt: ISODate | null;
  lastUsedAt: ISODate | null;
  lastUsedIp: string | null;
  revokedAt: ISODate | null;
  createdAt: ISODate;
  updatedAt: ISODate;
  createdBy: { id: number; username: string } | null;
}

/** Ответ create/regenerate: ключ целиком показывается один раз */
export type ApiKeyWithSecret = ApiKey & { key: string };

export interface ApiKeyScope {
  scope: string;
  description: string;
}

export interface CreateApiKeyDto {
  name: string;
  description?: string;
  scopes?: string[];
  allowedIps?: string[];
  rateLimitPerMinute?: number | null;
  expiresInDays?: number;
}

export interface UpdateApiKeyDto {
  name?: string;
  description?: string | null;
  scopes?: string[];
  allowedIps?: string[];
  rateLimitPerMinute?: number | null;
  isActive?: boolean;
  expiresAt?: string | null;
}

// ── Настройки ──────────────────────────────────────────────────────────────
export interface RefusalMonitoringSettings {
  enabled: boolean;
  intervalSec: number;
  windowHours: number;
  statusIds: number[];
  useRejectionReason: boolean;
  autoCancelBeforeSupplier: boolean;
}

/** Группа способов доставки / оплаты (ID из CRM) - для условий IF в шаблонах: when.delivery: ["group:<key>"] */
export interface MethodGroup {
  key: string;
  name: string;
  crmIds: number[];
}
export interface MethodGroups {
  delivery: MethodGroup[];
  payment: MethodGroup[];
}

/** Проверка покупателя в BlackBox (ключ API - в env сервера, остальное здесь) */
export interface BlackboxSettings {
  enabled: boolean;
  /** EVERY_ORDER - каждый заказ новым запросом; PERIOD - по телефону раз в periodHours */
  recheck: 'EVERY_ORDER' | 'PERIOD';
  periodHours: number;
  /** ALL - всех; COD - только заказы с наложенным платежом */
  scope: 'ALL' | 'COD';
  /** Порог: невыкупов не меньше holdMinTracks ИЛИ убытков не меньше holdMinLoss (0 - не учитывать) */
  holdMinTracks: number;
  holdMinLoss: number;
  /** Учитывать невыкупы за последние N месяцев (0 - за всё время) */
  lookbackMonths: number;
  /** HOLD - ждёт решения оператора; FLAG - только пометка и тикет */
  action: 'HOLD' | 'FLAG';
}

export type CrmStatusRole = 'SHIPPED' | 'REFUSAL' | 'ON_PLACED' | 'ON_TTN' | 'ON_FAILED' | 'DELIVERED' | 'RETURNED';
export interface CrmStatusItem {
  name: string;
  id: number | null;
  roles: CrmStatusRole[];
}

export interface Settings {
  orderView?: { showTotals: boolean };
  refusalMonitoring: RefusalMonitoringSettings;
  blackbox: BlackboxSettings;
  methodGroups: MethodGroups;
  screenshotRotation: ScreenshotRotation;
  crmStatuses: { items: CrmStatusItem[] };
  crmTaskStatusValues: {
    values: Record<string, number | string | null>;
    /** Передавать колонку «Статус автозаказа» в CRM */
    enabled: boolean;
    /** Коды статусов, которые в CRM не передаются */
    skip: string[];
  };
  meta: {
    crmStatusRoles: { key: CrmStatusRole; label: string }[];
    crmTaskStatuses: { code: string; label: string; description: string }[];
    /** Ключ BlackBox задан в env сервера */
    blackboxConfigured: boolean;
    /** Общая ссылка на PDF ТТН (SALESDRIVE_TTN_PDF_URL), например {base}/{delivery_code}/print-marking/{ttn}/1/?formId=1 */
    ttnPdfUrlTemplate: string;
    /** Код страницы Новой почты по умолчанию (nova-poshta) */
    ttnPdfDefaultNpCode: string;
  };
}

/** Ротация скриншотов: правило «задания в этих статусах - удалять скриншоты старше N дней» */
export interface ScreenshotRotationRule {
  statuses: TaskStatus[];
  afterDays: number;
}
export interface ScreenshotRotation {
  enabled: boolean;
  rules: ScreenshotRotationRule[];
  /** Скриншоты без задания: удалять через N дней (null - не трогать) */
  orphanDays: number | null;
  keepTicketShots: boolean;
  keepErrorShots: boolean;
}
export interface RotationPreview {
  total: { count: number; bytes: number };
  toDelete: { count: number; bytes: number };
  keptForTickets: number;
}
/** Скриншот задания (карточка задания) */
export interface OrderScreenshot {
  id: number;
  key: string;
  step: string | null;
  phase: 'BEFORE' | 'AFTER' | 'ERROR' | 'OTHER' | null;
  size: number;
  mimeType: string;
  createdAt: ISODate;
  url: string | null;
}

export interface SettingsPatch {
  orderView?: { showTotals: boolean };
  refusalMonitoring?: Partial<RefusalMonitoringSettings>;
  blackbox?: Partial<BlackboxSettings>;
  methodGroups?: Partial<MethodGroups>;
  screenshotRotation?: Partial<ScreenshotRotation>;
  crmStatuses?: { items: CrmStatusItem[] };
  crmTaskStatusValues?: { values?: Record<string, number | string | null>; enabled?: boolean; skip?: string[] };
}

export type ChecklistStatus = 'ok' | 'warn' | 'error' | 'off';
export interface Checklist {
  items: { key: string; title: string; status: ChecklistStatus; details: string[]; todo?: string }[];
  done: number;
  total: number;
}

// ── CRM ────────────────────────────────────────────────────────────────────
export interface RateWindow {
  used: number;
  limit: number;
}

export interface CrmSyncStatus {
  provider: string;
  configured: boolean;
  pollerEnabledByEnv: boolean;
  fields: Record<string, string>;
  writeback: { enabled: boolean; mode: string };
  enabled: boolean;
  intervalSec: number;
  cursor: ISODate | null;
  isRunning: boolean;
  lastRunAt: ISODate | null;
  lastSuccessAt: ISODate | null;
  lastError: string | null;
  lastFetched: number | null;
  lastCreated: number | null;
  lastUpdated: number | null;
  extraFilters: Record<string, unknown> | null;
  monitorLastRunAt: ISODate | null;
  monitorLastError: string | null;
  rateLimit: { minute: RateWindow; hour: RateWindow; day: RateWindow };
}

export interface CrmSyncSettingsDto {
  enabled?: boolean;
  intervalSec?: number;
  extraFilters?: Record<string, unknown> | null;
  resetCursor?: string | null;
}

export interface CrmSyncRunResult {
  status: 'ok' | 'error' | 'skipped' | string;
  fetched?: number;
  created?: number;
  updated?: number;
  unchanged?: number;
  ignored?: number;
  pages?: number;
  error?: string;
}

export type OutboxStatus = 'PENDING' | 'SENT' | 'FAILED';
export interface OutboxItem {
  id: number;
  provider: string;
  crmId: string;
  orderId: number | null;
  kind: string;
  data: Record<string, unknown>;
  status: OutboxStatus;
  attempts: number;
  nextAttemptAt: ISODate | null;
  lastError: string | null;
  sentAt: ISODate | null;
  createdAt: ISODate;
}
export type OutboxPage = Paginated<OutboxItem> & { counts: Partial<Record<OutboxStatus, number>> };

export interface CrmTaskStatuses {
  field: string;
  errorField: string;
  supplierOrderField: string;
  /** Колонка «Коментар для постачальника», которую сервис читает (null - не задана) */
  supplierCommentField: string | null;
  enabled: boolean;
  statuses: { code: string; label: string; description: string; crmValue: number | string | null }[];
}

export interface RefusalsStatus {
  settings: RefusalMonitoringSettings;
  refusalStatusIds: number[];
  lastRunAt: ISODate | null;
  lastError: string | null;
  cursor: ISODate | null;
  refusalsToday: Partial<Record<RefusalStage, number>>;
}

export const CRM_DICTIONARIES = ['paymentMethods', 'deliveryMethods', 'statuses'] as const;
export type CrmDictionary = (typeof CRM_DICTIONARIES)[number];
export interface DictionaryImportCounts {
  total: number;
  created: number;
  updated: number;
  unchanged: number;
}
export type DictionaryImportResult = Partial<Record<CrmDictionary, DictionaryImportCounts | { error: string }>>;

// ── Файлы, справочники, Telegram ───────────────────────────────────────────
export type FileKind = 'TTN' | 'SCREENSHOT' | 'OTHER';
export interface StoredFile {
  id: number;
  key: string;
  bucket: string;
  kind: FileKind;
  originalName: string | null;
  mimeType: string | null;
  size: number;
  sha256: string | null;
  uploadedBy: string | null;
  createdAt: ISODate;
  url: string | null;
}

export interface DictionaryItem {
  id: number;
  name: string;
  crmId: number | null;
  isActive: boolean;
  createdAt: ISODate;
  /** Только у способов доставки: своя полная ссылка на PDF ТТН ({base}, {ttn}) */
  ttnPdfUrl?: string | null;
  /** Только у способов доставки: код страницы службы в SalesDrive для {delivery_code} (nova-poshta, ukrposhta…) */
  ttnPdfCode?: string | null;
}

export interface TelegramLink {
  id: number;
  userId: number;
  telegramUserId: string;
  chatId: string;
  username: string | null;
  notify: boolean;
  minSeverity: TicketSeverity;
  mutedKinds: string[];
  notificationKinds?: Record<string, string>;
  createdAt: ISODate;
  lastSeenAt: ISODate | null;
  user?: { username: string };
}

export interface TelegramLinkCode {
  code: string;
  expiresAt: ISODate;
  command: string;
  deepLink: string | null;
}

// ── База товаров ───────────────────────────────────────────────────────────
export interface ProductLookupStatus {
  enabled: boolean;
  url: string | null;
  by: 'auto' | 'sku' | 'model';
  stockField: string;
  supplierField: string;
  stockRule: 'any' | 'enough';
  intervalSec: number;
  lastRunAt: ISODate | null;
  lastSuccessAt: ISODate | null;
  lastError: string | null;
  lastChecked: number;
  lastAwaiting: number;
  consecutiveFailures: number;
  /** Заданий ждут проверки / решения / отправляются со склада */
  pending: number;
  awaiting: number;
  ownStock: number;
}

export interface BaseProduct {
  productId: number;
  sku: string | null;
  model: string | null;
  name: string | null;
  active: boolean;
  ownStock: number | null;
  /** Наличие у поставщика (поле quantity) */
  supplierStock: number | null;
  price: number | null;
  dropprice: number | null;
}

export interface ProductLookupTestRow {
  query: string;
  searchable: boolean;
  status: BaseStatus;
  sku: string | null;
  ownStock: number | null;
  supplierStock: number | null;
  purchasePrice?: number | null;
  products: BaseProduct[];
}

// ── Обзвон и аналитика ──────────────────────────────────────────────────────
/** Почему нужен звонок: нет у поставщика (BAS), нет по базе нигде, другая цена, вручную */
export type CallReason = 'OUT_OF_STOCK' | 'NO_STOCK' | 'PRICE_CHANGED' | 'MANUAL';
export const CALL_STATUSES = ['TO_CALL', 'NO_ANSWER', 'WAIT', 'INFORMED', 'CANCELED', 'DONE'] as const;
export type CallStatus = (typeof CALL_STATUSES)[number];

export interface CallDto {
  callStatus: CallStatus | null;
  callNote?: string | null;
}

export interface AnalyticsDay {
  day: string;
  received: number;
  shipped: number;
  noStock: number;
  failedOther: number;
}

export interface AnalyticsSummary {
  period: { from: ISODate; to: ISODate; tz: string };
  outcomeTracking: {
    enabled: boolean;
    intervalSec: number;
    deliveredConfigured: boolean;
    returnedConfigured: boolean;
    lastRunAt: ISODate | null;
    lastError: string | null;
  };
  totals: {
    received: number;
    placed: number;
    ownStock: number;
    /** Отправлено: есть ТТН */
    sent: number;
    /** Отправлено, исход ещё неизвестен */
    inTransit: number;
    /** Покупатель забрал / возврат (по статусам CRM с ролями DELIVERED / RETURNED) */
    delivered: number;
    returned: number;
    amountDelivered: number;
    noStock: number;
    priceChanged: number;
    failed: number;
    canceled: number;
    inQueue: number;
    awaitingDecision: number;
    waitingTtn: number;
    buyerFlagged: number;
    refused: number;
    amountReceived: number;
    amountShipped: number;
    amountNoStock: number;
    avgPlaceMinutes: number | null;
  };
  byDay: AnalyticsDay[];
  bySupplier: {
    supplierId: number | null;
    name: string | null;
    received: number;
    placed: number;
    ownStock: number;
    sent: number;
    delivered: number;
    returned: number;
    noStock: number;
    priceChanged: number;
    failed: number;
  }[];
  topMissing: { sku: string | null; name: string | null; orders: number; quantity: number }[];
  calls: { byStatus: Record<CallStatus, number>; openTotal: number };
}

export interface CallRow {
  id: number;
  originalId: string;
  createdAt: ISODate;
  taskStatus: TaskStatus;
  failReason: FailReason | null;
  callReason: CallReason | null;
  callStatus: CallStatus | null;
  callNote: string | null;
  callMarkedAt: ISODate | null;
  callUpdatedAt: ISODate | null;
  callUpdatedBy: string | null;
  paymentAmount: number | null;
  supplier: { id: number; name: string } | null;
  buyerName: string | null;
  phone: string | null;
  items: {
    id: number;
    name: string;
    variant: string | null;
    quantity: number;
    sku: string | null;
    supplierIssue: string | null;
    ownStockQty: number | null;
    supplierStockQty: number | null;
    missing: boolean;
  }[];
}

export interface PeriodQuery {
  from: string;
  to: string;
  tz?: string;
  supplierId?: number;
}

export interface CallListQuery extends Partial<PeriodQuery> {
  callStatus?: CallStatus[];
  reason?: CallReason;
  q?: string;
  all?: '0' | '1';
  page?: number;
  limit?: number;
}

// ── BlackBox: чёрный список покупателей ────────────────────────────────────
/** SUPPLIER_CHOICE - товары по базе товаров у разных поставщиков: оператор выбирает поставщика */
export type DecisionReason = 'OWN_STOCK' | 'BUYER_RISK' | 'SUPPLIER_CHOICE';

/** Кандидат при выборе поставщика: поставщик из базы товаров и его товары в заявке */
export interface SupplierCandidate {
  supplierId: number;
  name: string;
  items: string[];
}
/** CLEAN - не найден; NOTICE - найден, но ниже порога; FLAGGED - порог достигнут; SKIPPED - проверка пропущена */
export type BuyerRisk = 'CLEAN' | 'NOTICE' | 'FLAGGED' | 'SKIPPED';

export interface BlackboxTrack {
  date: string | null;
  city: string | null;
  warehouse: string | null;
  type: string | null;
  cost: number | null;
  comment: string | null;
}

export interface BuyerPhoneReport {
  role: 'recipient' | 'customer';
  phone: string;
  found: boolean;
  names: string[];
  tracks: BlackboxTrack[];
  totalCost: number;
  cached: boolean;
  checkedAt: ISODate;
}

export interface BuyerReport {
  phones: BuyerPhoneReport[];
  /** Невыкупов и убытков с учётом срока (по ним сравнивается порог) */
  tracks: number;
  totalCost: number;
  /** Всего записей за всё время */
  allTracks?: number;
  /** Порог на момент проверки */
  rule?: Pick<BlackboxSettings, 'holdMinTracks' | 'holdMinLoss' | 'lookbackMonths' | 'action'>;
  skipReason?: string;
}

export interface BlackboxStatus {
  /** Ключ API задан в env */
  configured: boolean;
  /** Ключ задан и проверка включена в настройках */
  enabled: boolean;
  settings: BlackboxSettings;
  intervalSec: number;
  pending: number;
  flagged30d: number;
  awaitingDecision: number;
  queriesLeft: number | null;
  requests: number;
  cacheHits: number;
  lastRunAt: ISODate | null;
  lastSuccessAt: ISODate | null;
  lastError: string | null;
  lastChecked: number;
  lastFlagged: number;
  consecutiveFailures: number;
}

export interface BlackboxTestResult {
  phone: string;
  cached: boolean;
  found: boolean;
  names: string[];
  tracks: BlackboxTrack[];
  totalCost: number;
  tracksCount: number;
  /** С учётом срока из настроек */
  recentTracks: number;
  recentCost: number;
  risk: BuyerRisk;
  flagged: boolean;
  queriesLeft: number | null;
}

/** Отзыв о покупателе в BlackBox (API v2): 1 - Нова пошта, 4 - Delivery */
export type TrackType = 1 | 4;

export interface BlackboxReportDto {
  orderId?: number | null;
  phone: string;
  ttn: string;
  lastName: string;
  firstName?: string | null;
  typeTrack: TrackType;
  comment?: string | null;
  city?: string | null;
  /** ДД.ММ.ГГГГ */
  date?: string | null;
  cost?: number | null;
}

export interface BlackboxReportRow {
  id: number;
  orderId: number | null;
  originalId: string | null;
  ttn: string;
  typeTrack: number;
  cost: number | null;
  phone: string | null;
  lastName: string | null;
  firstName: string | null;
  comment: string | null;
  city: string | null;
  date: string | null;
  createdBy: string;
  createdAt: ISODate;
}

export interface BlackboxReportDraft extends Omit<BlackboxReportDto, 'typeTrack'> {
  orderId: number;
  originalId: string;
  typeTrack: TrackType | null;
  providerWarning: string | null;
  deliveryProvider: string | null;
  reports: BlackboxReportRow[];
}

export interface DecisionDto {
  confirmNoOrder?: boolean;
  source: FulfillmentSource;
  deliveryNumber?: string | null;
}

// ── ИИ-помощник для шаблонов ───────────────────────────────────────────────
export interface AiStatus {
  enabled: boolean;
  provider: 'anthropic' | 'openai';
  model: string;
}
export type AiBlockKind = 'template' | 'steps' | 'step' | 'popups' | 'selector' | 'other';
export interface AiJsonBlock {
  index: number;
  kind: AiBlockKind;
  json: string;
  valid: boolean;
  errors: string[];
}
export interface AiChatMessage {
  role: 'user' | 'assistant';
  content: string;
}
export interface AiAssistRequest {
  supplierId: number;
  variant: TemplateVariant;
  messages: AiChatMessage[];
  html?: { label: string; content: string }[];
  draft?: string;
}
export interface AiAssistResponse {
  reply: string;
  blocks: AiJsonBlock[];
  /** Сервер нашёл ошибки в JSON и попросил модель исправить */
  repaired: boolean;
  truncated: boolean;
  model: string;
  usage: { inputTokens: number; outputTokens: number };
}

// ── Сервисные заявки (CRM по расписанию) ──────────────────────────────────
export interface ServiceOrderItem {
  sku: string;
  quantity: number;
  /** Цена за штуку; null - из базы товаров */
  price?: number | null;
}
export interface ServiceOrderTask {
  id: number;
  name: string;
  enabled: boolean;
  statusId: number;
  items: ServiceOrderItem[];
  scheduleType: 'ONCE' | 'DAILY';
  runAt: ISODate | null;
  time: string | null;
  /** 1-7 (пн-вс); пусто - каждый день */
  weekdays: number[];
  nextRunAt: ISODate | null;
  lastRunAt: ISODate | null;
  lastOk: boolean | null;
  lastError: string | null;
  lastCrmId: string | null;
  runsCount: number;
  createdAt: ISODate;
}
export type ServiceOrderTaskDto = Pick<
  ServiceOrderTask,
  'name' | 'enabled' | 'statusId' | 'items' | 'scheduleType' | 'weekdays'
> & {
  runAt?: string | null;
  time?: string | null;
};
export interface ServiceOrdersList {
  items: ServiceOrderTask[];
  meta: { apiKeyConfigured: boolean; timezone: string };
}
export interface ResolvedServiceItem {
  sku: string;
  quantity: number;
  price: number;
  name: string;
  crmProductId: string | null;
  source: 'crm' | 'base' | 'none';
}
export interface ServiceOrderRun {
  id: number;
  createdAt: ISODate;
  manual: boolean;
  ok: boolean;
  crmOrderId: string | null;
  error: string | null;
  items: ResolvedServiceItem[] | null;
}

// ── Справочник Новой почты ────────────────────────────────────────────────
export interface NpStatus {
  enabled: boolean;
  hasApiKey: boolean;
  intervalHours: number;
  count: number;
  citiesCount: number;
  isRunning: boolean;
  startedAt: ISODate | null;
  lastSuccessAt: ISODate | null;
  lastError: string | null;
  lastErrorAt: ISODate | null;
  lastTotal: number;
  lastCitiesTotal: number;
  lastRemoved: number;
  nextAt: ISODate | null;
}
export interface NpWarehouseRow {
  ref: string;
  number: string | null;
  cityName: string | null;
  cityRef: string | null;
  category: string | null;
  description: string;
  /** Начало названия для XPath starts-with (delivery.branchPrefix) */
  prefix: string | null;
}
