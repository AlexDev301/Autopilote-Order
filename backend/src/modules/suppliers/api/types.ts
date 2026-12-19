// API поставщиков: каждый поставщик с API - отдельный адаптер в коде (opt-drop.ts и т.п.), регистрируется в registry.ts.
// Сейчас API используется для мониторинга: статус заказа и ТТН поставщика. Оформление заказа - по-прежнему шаблоном.

export type Carrier = 'novaposhta' | 'ukrposhta' | 'meest' | 'rozetka_delivery';

/** Состояние заказа у поставщика, как его вернул API */
export type ApiOrderState = {
  /** Номер, по которому запросили (как в supplierOrderId) */
  id: string;
  /** Статус - значение API (код), по нему статус узнаётся в «Статусах поставщика»: «canceled», «accepted:data_scan» */
  statusCode: string | null;
  /** Подпись статуса словами - название нового статуса в «Статусах поставщика» (можно переименовать) */
  status: string | null;
  /** Подсказки для нового статуса (применяются только при первом появлении, дальше решает оператор) */
  statusHints?: { isCancel?: boolean; isFinal?: boolean };
  ttn: string | null;
  carrier?: Carrier;
};

/** Статус, который API может вернуть: для «Заполнить статусы из API» */
export type KnownStatus = { code: string; label: string; isCancel?: boolean; isFinal?: boolean };

export type FetchResult = { orders: ApiOrderState[]; notFound: string[] };

/** Ошибка API: message - для оператора; auth - неверный токен (повторять бессмысленно до исправления) */
export class SupplierApiError extends Error {
  constructor(
    message: string,
    readonly auth = false
  ) {
    super(message);
  }
}

export interface SupplierApiAdapter {
  /** Ключ в supplies.api_provider */
  key: string;
  /** Название для панели */
  label: string;
  /** Все статусы, которые бывают в API (код + подпись) */
  knownStatuses: KnownStatus[];
  /** Сколько заказов можно запросить одним вызовом */
  maxBatch: number;
  /** Номер заказа у поставщика (supplierOrderId) в виде, который принимает API; null - номер не подходит */
  normalizeId(supplierOrderId: string): string | null;
  /** Статус и ТТН заказов по номерам у поставщика (уже нормализованным) */
  fetchOrders(token: string, ids: string[]): Promise<FetchResult>;
}
