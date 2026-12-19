// Права (scopes) API-ключей. '*' - полный доступ ко всему, что доступно по ключу.
export const API_KEY_SCOPES = {
  '*': 'Полный доступ',
  'orders:read': 'Чтение заданий',
  'orders:write': 'Работа с заданиями: взять в работу, результат размещения, ТТН',
  'orders:raw': 'Исходный JSON заявки из CRM (includeRaw=true, содержит ПДн) - не входит в набор исполнителя',
  'tickets:read': 'Чтение тикетов',
  'tickets:write': 'Создание тикетов (ошибки исполнителя, скриншоты)',
  'products:read': 'Чтение товаров',
  'products:write': 'Изменение товаров',
  'dictionaries:read': 'Чтение справочников (способы оплаты/доставки, поставщики)',
  'dictionaries:write': 'Изменение справочников',
  'crm:sync': 'Ручной запуск синхронизации с CRM и просмотр её статуса',
  'files:read': 'Скачивание файлов из S3 (ТТН, скриншоты)',
  'files:write': 'Загрузка файлов в S3',
  'suppliers:read': 'Чтение поставщиков',
  'suppliers:credentials': 'Получение расшифрованных логина/пароля/cookies кабинета поставщика и сохранение cookies'
} as const;

export type ApiKeyScope = keyof typeof API_KEY_SCOPES;
export const API_KEY_SCOPE_LIST = Object.keys(API_KEY_SCOPES) as [ApiKeyScope, ...ApiKeyScope[]];

/** Набор по умолчанию для ключа BAS */
export const BAS_DEFAULT_SCOPES: ApiKeyScope[] = [
  'orders:read',
  'orders:write',
  'tickets:write',
  'dictionaries:read',
  'files:read',
  'files:write',
  'suppliers:read',
  'suppliers:credentials'
];

export function hasScopes(granted: string[], required: string[]): boolean {
  if (granted.includes('*')) return true;
  return required.every(s => granted.includes(s));
}
