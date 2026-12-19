import { z } from 'zod';

// Схемы намеренно «мягкие»: SalesDrive отдаёт много полей, часть зависит от настроек
// аккаунта. Нам важны только перечисленные; всё остальное сохраняется в crmPayload.

const num = z.union([z.number(), z.string()]).transform(v => Number(v)).pipe(z.number().finite());
const optNum = z.union([num, z.null()]).optional().catch(undefined);
const optStr = z
  .union([z.string(), z.number()])
  .transform(v => String(v))
  .nullable()
  .optional()
  .catch(undefined);

export const sdContactSchema = z
  .object({
    id: optNum,
    fName: optStr,
    lName: optStr,
    mName: optStr,
    phone: z.union([z.array(z.union([z.string(), z.number()])), z.string(), z.number()]).nullable().optional().catch(undefined),
    email: z.union([z.array(z.string()), z.string()]).nullable().optional().catch(undefined)
  })
  .passthrough();

export const sdProductSchema = z
  .object({
    productId: optStr,
    id: optStr,
    text: optStr,
    name: optStr,
    sku: optStr,
    parameter: optStr,
    amount: optNum,
    price: optNum,
    // Скидка на позицию: percentDiscount = 1 - discount в процентах, иначе - деньгами на всю позицию.
    // Отрицательная скидка - наценка
    discount: optNum,
    percentDiscount: optNum
  })
  .passthrough();

export const sdDeliverySchema = z
  .object({
    provider: optStr,
    cityName: optStr,
    address: optStr,
    branchNumber: optStr,
    trackingNumber: optStr,
    // Тип доставки Новой почты: WarehouseWarehouse (отделение), WarehouseDoors (адрес), WarehousePostomat (почтомат)
    type: optStr,
    // Адресная доставка: улица, дом, квартира отдельными полями (общего address нет)
    streetName: optStr,
    house: optStr,
    flat: optStr,
    // Коды Новой почты: город и отделение (по branchRef название отделения берётся из справочника НП)
    cityRef: optStr,
    branchRef: optStr,
    // Почтовый индекс (Укрпочта): название поля у разных служб разное
    postIndex: optStr,
    postcode: optStr,
    postCode: optStr,
    zip: optStr,
    zipCode: optStr,
    index: optStr
  })
  .passthrough();

export const sdOrderSchema = z
  .object({
    id: num,
    statusId: optNum,
    rejectionReasonId: optNum,
    orderTime: optStr,
    updateAt: optStr,
    comment: optStr,
    paymentAmount: optNum,
    prepaymentAmount: optNum,
    payment_method: optNum,
    shipping_method: optNum,
    primaryContact: sdContactSchema.nullable().optional().catch(undefined),
    products: z.array(sdProductSchema).nullable().optional().catch([]),
    ord_delivery_data: z
      .union([z.array(sdDeliverySchema), sdDeliverySchema])
      .nullable()
      .optional()
      .catch(undefined)
  })
  .passthrough();

export const sdListResponseSchema = z
  .object({
    status: z.string().optional(),
    message: z.string().optional(),
    data: z.array(z.unknown()).default([]),
    pagination: z
      .object({
        currentPage: optNum,
        pageCount: optNum,
        perPage: optNum,
        totalCount: optNum
      })
      .passthrough()
      .optional()
      .catch(undefined)
  })
  .passthrough();

export type SdOrder = z.infer<typeof sdOrderSchema>;
export type SdListResponse = z.infer<typeof sdListResponseSchema>;
