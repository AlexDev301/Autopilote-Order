// Окружение для тестов. БД - только отдельная тестовая (DATABASE_URL_TEST), никогда не рабочая.
// Перед запуском примените миграции к тестовой БД:
//   DATABASE_URL=$DATABASE_URL_TEST npx prisma migrate deploy
export const HAS_TEST_DB = Boolean(process.env.DATABASE_URL_TEST);

if (!HAS_TEST_DB) {
  console.warn('\n[tests] DATABASE_URL_TEST не задан - тесты с БД пропущены.\n');
}

Object.assign(process.env, {
  NODE_ENV: 'test',
  // Без тестовой БД - заглушка, чтобы модули импортировались (запросов к ней не будет)
  DATABASE_URL: process.env.DATABASE_URL_TEST ?? 'postgresql://skip:skip@127.0.0.1:1/skip',
  JWT_ACCESS_SECRET: 'test-secret-'.padEnd(48, 'x') + Math.random().toString(36).slice(2),
  ENCRYPTION_KEY: 'a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6',
  CRM_POLLER_ENABLED: 'false',
  // Запись в CRM включена (запросов не будет - проверяем только очередь crm_outbox)
  SALESDRIVE_URL: 'http://127.0.0.1:1',
  SALESDRIVE_API_KEY: 'test',
  SALESDRIVE_STATUS_ON_PLACED: '4',
  SALESDRIVE_STATUS_ON_FAILED: '9',
  STALE_LOCK_REQUEUE: 'false',
  TASK_LOCK_TIMEOUT_MIN: '15',
  // Синхронизация: маленький лимит страниц, чтобы проверить неполный прогон
  SALESDRIVE_MAX_PAGES_PER_RUN: '3',
  SALESDRIVE_PAGE_LIMIT: '2',
  // Ссылки на файлы без обращения к S3
  S3_PUBLIC_URL: 'https://files.test'
});
