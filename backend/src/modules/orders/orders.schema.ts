import { z } from 'zod';
import { ttnNumberField } from './ttn-format';
import { httpUrl } from '@/shared/schemas/url.schema';

/** Токен выдачи задания (из ответа POST /orders/claim); можно передать и заголовком X-Claim-Token */
export const claimTokenField = z.uuid('claimToken должен быть UUID').optional();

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

const filterIds = z.string().max(1200).transform(v => v.split(','))
    .pipe(z.array(z.coerce.number<string>().int().positive().max(2147483647)).min(1).max(100)).optional();

export const listOrdersQuerySchema = z.object({
  // Можно несколько через запятую: ?taskStatus=NEW,FAILED
  taskStatus: z
    .string()
    .transform(v => v.split(',').map(s => s.trim().toUpperCase()))
    .pipe(z.array(z.enum([...TASK_STATUSES, 'WAITING_TOP_UP', 'REFUSED'])))
    .optional(),
  autoOrder: z.stringbool().optional(),
  setupTransportNumber: z.stringbool().optional(),
  supplierId: z.coerce.number().int().positive().optional(),
  supplierStatusIds: filterIds,
  deliveryMethodIds: filterIds,
  paymentMethodIds: filterIds,
  includeTotals: z.stringbool().optional(),
  // Поиск по ID заявки в CRM, ФИО, телефону, ТТН
  search: z.string().trim().min(1).optional(),
  createdFrom: z.coerce.date().optional(),
  createdTo: z.coerce.date().optional(),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(50),
  includeRaw: z.stringbool().default(false)
});

export const crmIdParamsSchema = z.object({
  crmId: z.string().trim().min(1).max(64)
});

export const getOrderQuerySchema = z.object({
  includeRaw: z.stringbool().default(false)
});

export const claimSchema = z.preprocess(
  v => v ?? {},
  z.object({
    supportsCrmRecheck: z.boolean().optional(),
    // BAS может брать задания только своего поставщика
    supplierId: z.int().positive().optional()
  })
);

/** Значения от BAS: переменные шаблона с report=true ({"cartCount": 5, "paymentDetails": "..."}) */
export const basVarsSchema = z
  .record(z.string().regex(/^[a-zA-Z][a-zA-Z0-9_]{0,39}$/), z.union([z.string().max(2000), z.number(), z.boolean(), z.null()]))
  .refine(v => Object.keys(v).length <= 50, 'Не больше 50 переменных');

/** Сумма от BAS: число или строка с сайта («1 250,50 грн») - разбирается в сервисе */
const moneyField = z.union([z.number(), z.string().trim().max(64)]).optional();

export const placementResultSchema = z
  .object({
    success: z.boolean(),
    claimToken: claimTokenField,
    supplierOrderId: z.string().trim().max(128).optional(),
    supplierId: z.int().positive().optional(),
    error: z.string().max(5000).optional(),
    // true - временная ошибка (таймаут сайта и т.п.), задание вернётся в очередь
    retryable: z.boolean().default(false),
    // true - кнопку оформления уже нажали, а результат неясен (заказ мог создаться): в очередь не вернётся,
    // повтор - только после подтверждения оператора «заказа у поставщика нет»
    submitted: z.boolean().default(false),
    // Причина ошибки - попадёт в статус заявки в CRM
    // CART_MISMATCH - корзина у поставщика не совпала с заказом (VERIFY_CART), заказ не оформлен
    // ABORTED - исполнитель прервал задание вручную (оператор остановил): FAILED без автоповтора, даже при retryable
    reason: z.enum(['AUTH_FAILED', 'SITE_CHANGED', 'PRICE_CHANGED', 'OUT_OF_STOCK', 'CART_MISMATCH', 'PAYMENT_METHOD_MISMATCH', 'ABORTED', 'OTHER']).optional(),
    // Значения переменных (READ / COUNT с report=true) - видны в задании в панели
    vars: basVarsSchema.optional(),
    // Сколько списано с баланса в кабинете поставщика за этот заказ и баланс после списания
    charged: moneyField,
    balance: moneyField,
    screenshotUrl: httpUrl.optional(),
    // Ключ скриншота, загруженного через POST /files (kind=SCREENSHOT)
    screenshotKey: z.string().min(1).optional()
  })
  .refine(v => v.success || v.error, { message: 'При success=false укажите error', path: ['error'] });

/** BAS: товара нет у поставщика / не найден / другая цена */
export const unavailableSchema = z.object({
  claimToken: claimTokenField,
  items: z
    .array(
      z
        .object({
          // Позиция задания (items[].id) или артикул
          itemId: z.int().positive().optional(),
          sku: z.string().trim().min(1).optional(),
          reason: z.enum(['OUT_OF_STOCK', 'NOT_FOUND', 'PRICE_CHANGED']).default('OUT_OF_STOCK'),
          // Цена у поставщика (для PRICE_CHANGED)
          supplierPrice: z.number().nonnegative().optional(),
          comment: z.string().max(500).optional()
        })
        .refine(i => i.itemId || i.sku, { message: 'Укажите itemId или sku' })
    )
    .min(1),
  screenshotKey: z.string().min(1).optional(),
  screenshotUrl: httpUrl.optional()
});

export const ttnSchema = z.object({
  claimToken: claimTokenField,
  deliveryNumber: ttnNumberField,
  // Внешняя ссылка на PDF ТТН...
  ttnFileUrl: httpUrl.optional(),
  // ...или ключ файла, загруженного через POST /files (kind=TTN) / POST /orders/:id/ttn-file
  ttnFileKey: z.string().min(1).optional(),
  // Служба доставки для записи ТТН в CRM; по умолчанию - из заявки (ord_delivery_data.provider)
  carrier: z.enum(['novaposhta', 'ukrposhta', 'meest', 'rozetka_delivery']).optional()
});

export const marketplaceResultSchema = z
  .object({
    success: z.boolean(),
    claimToken: claimTokenField,
    error: z.string().max(5000).optional(),
    screenshotUrl: httpUrl.optional(),
    screenshotKey: z.string().min(1).optional()
  })
  .refine(v => v.success || v.error, { message: 'При success=false укажите error', path: ['error'] });

export const updateOrderSchema = z.object({
  // Число - назначить поставщика вручную (синхронизация его больше не меняет); null - отвязать
  supplierId: z.int().positive().nullable().optional(),
  // Вернуть автоматический выбор поставщика из CRM (пересчитает следующая синхронизация)
  supplierAuto: z.literal(true).optional(),
  // Вручную из панели можно только вернуть в очередь или снять
  taskStatus: z.enum(['NEW', 'CANCELED']).optional(),
  deliveryNumber: ttnNumberField.nullable().optional(),
  ttnFileUrl: httpUrl.nullable().optional(),
  // Повтор задания, по которому у поставщика уже есть заказ (будет второй заказ). Только ADMIN
  force: z.boolean().optional(),
  // Повтор задания, по которому неизвестно, оформлен ли заказ (placementUncertain): оператор проверил кабинет - заказа нет
  confirmNoOrder: z.boolean().optional(),
  // Режим ТТН для этого задания (по умолчанию - как у поставщика)
  ttnMode: z.enum(['SUPPLIER_TTN', 'OWN_TTN']).optional(),
  ttnFileRequired: z.boolean().optional(),
  // Исключения товаров, на которые не нужно ставить ТТН
  skipTtnItemIds: z.array(z.int().positive()).optional()
}).refine(v => !(v.supplierAuto && typeof v.supplierId === 'number'), {
  message: 'supplierAuto нельзя передавать вместе с supplierId',
  path: ['supplierAuto']
});

// «Снова ждать ТТН»: сколько часов ждать (по умолчанию - «Ждать ТТН, часов» поставщика)
export const ttnWaitSchema = z.preprocess(v => v ?? {}, z.object({ hours: z.int().min(1).max(720).optional() }));

export const retrySchema = z.preprocess(
  v => v ?? {},
  z.object({ force: z.boolean().default(false), confirmNoOrder: z.boolean().default(false) })
);
export const heartbeatSchema = z.preprocess(
  v => v ?? {},
  z.object({
    claimToken: claimTokenField,
    beforeSubmit: z.boolean().optional(),
    // Что BAS делает сейчас («Корзина → Удалить товары», «Оформление → Город») - видно в панели
    step: z.string().trim().max(200).optional(),
    // Значения, прочитанные к этому моменту (сливаются с уже присланными)
    vars: basVarsSchema.optional(),
    // Баланс в кабинете поставщика (если прочитан по ходу работы)
    balance: moneyField
  })
);
export type HeartbeatDto = z.infer<typeof heartbeatSchema>;

export type ListOrdersQuery = z.infer<typeof listOrdersQuerySchema>;
export type ClaimDto = z.infer<typeof claimSchema>;
export type PlacementResultDto = z.infer<typeof placementResultSchema>;
export type TtnDto = z.infer<typeof ttnSchema>;
export type UnavailableDto = z.infer<typeof unavailableSchema>;
export type MarketplaceResultDto = z.infer<typeof marketplaceResultSchema>;
export type UpdateOrderDto = z.infer<typeof updateOrderSchema>;

/** Решение по заданию с товаром на нашем складе */
export const decisionSchema = z.object({
  // SUPPLIER - отправка от поставщика (задание уйдёт BAS), OWN_STOCK - со своего склада (BAS не получит)
  source: z.enum(['SUPPLIER', 'OWN_STOCK']),
  confirmNoOrder: z.boolean().optional(),
  // Для OWN_STOCK можно сразу указать ТТН - она запишется в заявку CRM
  deliveryNumber: ttnNumberField.nullish()
});
export type DecisionDto = z.infer<typeof decisionSchema>;

/** Обзвон: статус звонка покупателю (null - убрать заказ из обзвона) */
export const callSchema = z.object({
  callStatus: z.enum(['TO_CALL', 'NO_ANSWER', 'WAIT', 'INFORMED', 'CANCELED', 'DONE']).nullable(),
  callNote: z.string().trim().max(1000).nullable().optional()
});
export type CallDto = z.infer<typeof callSchema>;
