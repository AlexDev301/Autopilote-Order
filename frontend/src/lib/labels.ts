import type {
  BuyerRisk,
  CallReason,
  CallStatus,
  BaseStatus,
  FailReason,
  FileKind,
  OrderTtnMode,
  OutboxStatus,
  RefusalStage,
  SupplierTtnMode,
  TaskStatus,
  TemplateSlot,
  TicketSeverity,
  TicketSource,
  TicketStatus,
  UserRole
} from '@/api/types';

/** Подпись + цвет Mantine для значения enum. Один источник правды для бейджей, фильтров и селектов */
export interface EnumMeta {
  label: string;
  color: string;
}

export const TASK_STATUS: Record<TaskStatus, EnumMeta & { hint: string }> = {
  NEW: { label: 'В очереди', color: 'blue', hint: 'Ждёт, пока исполнитель возьмёт в работу' },
  PROCESSING: { label: 'В работе', color: 'violet', hint: 'Исполнитель оформляет заказ у поставщика' },
  WAITING_TTN: { label: 'Ждёт ТТН', color: 'yellow', hint: 'Заказ размещён, ждём номер ТТН' },
  TTN_RECEIVED: { label: 'ТТН получена', color: 'cyan', hint: 'Архивный статус' },
  COMPLETED: { label: 'Выполнено', color: 'teal', hint: 'Всё готово' },
  FAILED: { label: 'Ошибка', color: 'red', hint: 'Нужна проверка оператором' },
  CANCELED: { label: 'Снято', color: 'gray', hint: 'Задание отменено' },
  AWAITING_DECISION: {
    label: 'Ждёт решения',
    color: 'orange',
    hint: 'Товар есть на нашем складе, покупатель в чёрном списке BlackBox или товары у разных поставщиков - решите, как отправлять'
  },
  OWN_STOCK: { label: 'Со своего склада', color: 'indigo', hint: 'Отправка со своего склада, исполнитель не участвует' }
};

export const BASE_STATUS: Record<BaseStatus, EnumMeta> = {
  FOUND: { label: 'есть в базе', color: 'teal' },
  NOT_FOUND: { label: 'нет в базе', color: 'gray' },
  AMBIGUOUS: { label: 'несколько в базе', color: 'yellow' }
};

/** Обзвон: статус звонка покупателю */
export const CALL_STATUS: Record<CallStatus, EnumMeta & { hint: string }> = {
  TO_CALL: { label: 'Позвонить', color: 'red', hint: 'Покупателю ещё не звонили' },
  NO_ANSWER: { label: 'Не дозвонились', color: 'orange', hint: 'Позвонить ещё раз' },
  WAIT: { label: 'Подождёт', color: 'blue', hint: 'Покупатель готов подождать поступления' },
  INFORMED: { label: 'Сообщили', color: 'grape', hint: 'Покупателю сообщили, что товара нет' },
  CANCELED: { label: 'Отказался', color: 'gray', hint: 'Покупатель отказался от заказа' },
  DONE: { label: 'Закрыто', color: 'teal', hint: 'Вопрос решён' }
};

/** Обзвон: почему нужен звонок */
export const CALL_REASON: Record<CallReason, string> = {
  OUT_OF_STOCK: 'Нет у поставщика',
  NO_STOCK: 'Нет по базе нигде',
  PRICE_CHANGED: 'Другая цена',
  MANUAL: 'Отметил оператор'
};

/** Результат проверки покупателя в BlackBox */
export const BUYER_RISK: Record<BuyerRisk, EnumMeta & { hint: string }> = {
  CLEAN: { label: 'BlackBox: чисто', color: 'teal', hint: 'Покупателя нет в чёрном списке' },
  NOTICE: {
    label: 'BlackBox: ниже порога',
    color: 'gray',
    hint: 'Есть записи о невыкупах, но меньше порога из настроек'
  },
  FLAGGED: { label: 'BlackBox: в чёрном списке', color: 'dark', hint: 'Покупатель не забирал наложенный платёж' },
  SKIPPED: { label: 'BlackBox: не проверялся', color: 'gray', hint: 'Нет телефона, не наложка или пропущено вручную' }
};

export const FAIL_REASON: Record<FailReason, string> = {
  OUT_OF_STOCK: 'Нет в наличии',
  PRICE_CHANGED: 'Изменилась цена',
  AUTH_FAILED: 'Не удалось войти к поставщику',
  SITE_CHANGED: 'Сайт поставщика изменился',
  TTN_TIMEOUT: 'ТТН не пришла вовремя',
  MARKETPLACE_FAILED: 'Ошибка после оформления (архив)',
  NO_RESPONSE: 'Исполнитель не отвечает',
  CART_MISMATCH: 'Корзина не совпала с заказом',
  PAYMENT_METHOD_MISMATCH: 'Не подходит способ оплаты',
  ABORTED: 'Прервано исполнителем',
  OTHER: 'Другое'
};

export const REFUSAL_STAGE: Record<RefusalStage, string> = {
  BEFORE_SUPPLIER: 'До отправки поставщику',
  DURING_PLACEMENT: 'Во время оформления',
  AFTER_SUPPLIER: 'После заказа у поставщика',
  AFTER_TTN: 'После получения ТТН'
};

export const SUPPLIER_TTN_MODE: Record<SupplierTtnMode, EnumMeta> = {
  SUPPLIER_TTN: { label: 'ТТН поставщика', color: 'blue' },
  OWN_TTN: { label: 'Наша ТТН', color: 'grape' },
  BOTH: { label: 'Оба варианта', color: 'indigo' }
};

/** Варианты шаблона поставщика (appliesTo) */
export const TEMPLATE_VARIANT: Record<TemplateSlot, EnumMeta & { hint: string }> = {
  CANCEL: { label: 'Отмена заказа', color: 'red', hint: 'При отказе в CRM, только для разрешённых статусов до отправки' },
  STATUS: {
    label: 'Статус заказа',
    color: 'teal',
    hint: 'Мониторинг: найти заказ у поставщика и прочитать его статус'
  },
  TTN: { label: 'Ожидание ТТН', color: 'orange', hint: 'Мониторинг: найти заказ у поставщика и прочитать ТТН' },
  ALWAYS: { label: 'Универсальный', color: 'gray', hint: 'Запасной для всех вариантов, если нет отдельного' },
  OWN_TTN: { label: 'По нашей ТТН', color: 'grape', hint: 'Вписываем номер нашей ТТН' },
  OWN_TTN_FILE: { label: 'По нашей ТТН + PDF', color: 'violet', hint: 'Номер ТТН и загрузка PDF' },
  SUPPLIER_TTN: { label: 'ТТН поставщика', color: 'blue', hint: 'Заказ без ТТН, адрес получателя, ждём ТТН поставщика' }
};

export const ORDER_TTN_MODE: Record<OrderTtnMode, string> = {
  SUPPLIER_TTN: 'ТТН создаёт поставщик',
  OWN_TTN: 'Отправка по нашей ТТН'
};

export const TICKET_STATUS: Record<TicketStatus, EnumMeta> = {
  OPEN: { label: 'Открыт', color: 'red' },
  PROCESSING: { label: 'В работе', color: 'yellow' },
  CLOSE: { label: 'Закрыт', color: 'gray' }
};

export const SEVERITY: Record<TicketSeverity, EnumMeta> = {
  LOW: { label: 'Низкая', color: 'gray' },
  MEDIUM: { label: 'Средняя', color: 'blue' },
  HIGH: { label: 'Высокая', color: 'orange' },
  CRITICAL: { label: 'Критическая', color: 'red' }
};

export const TICKET_SOURCE: Record<TicketSource, string> = {
  PANEL: 'Панель',
  BAS: 'Исполнитель',
  BACKEND: 'Сервер'
};

export const FILE_KIND: Record<FileKind, EnumMeta> = {
  TTN: { label: 'ТТН', color: 'teal' },
  SCREENSHOT: { label: 'Скриншот', color: 'violet' },
  OTHER: { label: 'Другое', color: 'gray' }
};

export const OUTBOX_STATUS: Record<OutboxStatus, EnumMeta> = {
  PENDING: { label: 'В очереди', color: 'yellow' },
  SENT: { label: 'Отправлено', color: 'teal' },
  FAILED: { label: 'Ошибка', color: 'red' }
};

export const ROLE: Record<UserRole, EnumMeta> = {
  ADMIN: { label: 'Администратор', color: 'brand' },
  OPERATOR: { label: 'Оператор', color: 'cyan' }
};

/** Данные для <Select data={...}> из словаря */
export function toSelectData<K extends string>(map: Record<K, EnumMeta | string>): { value: K; label: string }[] {
  return (Object.entries(map) as [K, EnumMeta | string][]).map(([value, meta]) => ({
    value,
    label: typeof meta === 'string' ? meta : meta.label
  }));
}
