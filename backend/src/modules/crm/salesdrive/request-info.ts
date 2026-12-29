// Записываем только фиксированные коды. Параметры URL, тела ответов и ключи в журнал не попадают.
export const purposes = {
  sync: 'Синхронизация заявок',
  refresh: 'Обновление заявки',
  bulk: 'Массовое обновление',
  refusals: 'Мониторинг отказов',
  outcomes: 'Проверка результатов заказов',
  preflight: 'Проверка перед оформлением',
  cancellation: 'Проверка перед отменой',
  sites: 'Загрузка сайтов',
  statuses: 'Справочник статусов',
  'shipping-methods': 'Справочник доставки',
  'payment-methods': 'Справочник оплаты',
  test: 'Проверка подключения',
  botTest: 'Проверка подключения из Telegram',
  service: 'Создание сервисной заявки',
  serviceStatus: 'Статус сервисной заявки',
  verifyStatus: 'Сверка при ручной смене статуса',
  manualStatus: 'Ручная смена статуса',
  verifyTtn: 'Сверка ТТН перед заменой',
  replaceAuto: 'Автозамена ТТН',
  replace: 'Подтверждённая замена ТТН',
  taskId: 'Передача ID задания',
  taskStatus: 'Передача статуса задания',
  orderStatus: 'Изменение статуса заявки',
  supplierOrder: 'Передача номера заказа поставщика',
  ttn: 'Передача ТТН',
  read: 'Чтение заявок',
  write: 'Обновление данных заявки',
  pdf: 'PDF ТТН',
  pdf2: 'PDF НП /2/',
  pdf1: 'PDF НП /1/ (резерв)',
  legacy: 'Без детализации (старые записи)'
} as const;
export type Purpose = keyof typeof purposes;
export type RequestInfo = {
  manual?: boolean;
  operation?: Purpose;
  crmId?: string;
  requestPage?: number;
  attempt?: number;
};
export function writePurpose(kind: string): Purpose {
  switch (kind.split(':')[0]) {
    case 'TASK_ID':
      return 'taskId';
    case 'TASK_STATUS':
      return 'taskStatus';
    case 'SUPPLIER_ORDER':
      return 'supplierOrder';
    case 'STATUS':
      return 'orderStatus';
    case 'TTN':
      return 'ttn';
    default:
      return 'write';
  }
}
export function safeId(id?: string) {
  return id && /^\d{1,24}$/.test(id) ? id : null;
}
