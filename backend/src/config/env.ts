import { z } from 'zod';

const bool = z
  .enum(['true', 'false', '1', '0'])
  .transform(v => v === 'true' || v === '1');

const envSchema = z.object({
  NODE_ENV: z
    .enum(['development', 'production', 'test'])
    .default('development'),
  PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  DATABASE_URL: z.url({ protocol: /^postgres(ql)?$/ }),
  // За каким прокси стоит сервис: false (без прокси), true, число хопов, loopback, список IP/CIDR через запятую
  TRUST_PROXY: z.string().default('false'),
  // Секрет для создания первого администратора через HTTP (заголовок X-Bootstrap-Token).
  // Не задан - первый админ создаётся только CLI: npm run user:create-admin
  BOOTSTRAP_TOKEN: z.string().min(16, 'BOOTSTRAP_TOKEN: минимум 16 символов').optional(),
  // Ограничение частоты запросов к /auth (вход, 2FA, refresh, регистрация) - на IP в минуту
  AUTH_RATE_LIMIT_PER_MIN: z.coerce.number().int().positive().default(20),
  CORS_ORIGIN: z
    .string()
    .default('http://localhost:5173')
    .transform(value => value.split(',').map(origin => origin.trim()))
    .pipe(z.array(z.url())),

  // ===== Auth =====
  // Секрет подписи access-токена (минимум 32 символа)
  JWT_ACCESS_SECRET: z.string().min(32, 'JWT_ACCESS_SECRET: минимум 32 символа'),
  // Время жизни access-токена (формат jsonwebtoken: 15m, 1h ...)
  JWT_ACCESS_TTL: z.string().default('15m'),
  // Время жизни refresh-токена в днях
  JWT_REFRESH_TTL_DAYS: z.coerce.number().int().positive().default(30),
  JWT_ISSUER: z.string().default('auto-order'),
  // Ключ шифрования AES-256-GCM (32 байта в hex = 64 символа) - 2FA-секреты и т.п.
  ENCRYPTION_KEY: z
    .string()
    .regex(/^[0-9a-fA-F]{64}$/, 'ENCRYPTION_KEY: 64 hex-символа (32 байта)'),
  // Стоимость bcrypt для паролей и для API-ключей/refresh-токенов
  BCRYPT_ROUNDS: z.coerce.number().int().min(10).max(15).default(12),
  BCRYPT_TOKEN_ROUNDS: z.coerce.number().int().min(8).max(14).default(10),
  // Secure-флаг для cookie (в проде за HTTPS - true)
  COOKIE_SECURE: bool.optional(),
  // Блокировка перебора: N неудачных входов за окно
  LOGIN_MAX_FAILS: z.coerce.number().int().positive().default(5),
  LOGIN_FAIL_WINDOW_MIN: z.coerce.number().int().positive().default(15),

  // ===== SalesDrive CRM =====
  SALESDRIVE_URL: z.url().default('https://saleswave.salesdrive.me'),
  SALESDRIVE_API_KEY: z.string().optional(),
  // Включить фоновый опрос CRM
  CRM_POLLER_ENABLED: bool.default(true),
  // Интервал опроса по умолчанию (можно поменять через API, хранится в БД).
  // 180 c = 480 запросов/сутки на опрос; остальное из лимита 1000/сутки - на запись в CRM.
  SALESDRIVE_POLL_INTERVAL_SEC: z.coerce.number().int().min(30).default(180),
  // Поля заявки в SalesDrive
  // «Автозамовлення» - передать заявку в сервис
  SALESDRIVE_FIELD_AUTO_ORDER: z.string().default('avtozamovlenna_2'),
  // «Авто ТТН» - ставить ТТН на маркетплейс
  SALESDRIVE_FIELD_SETUP_TTN: z.string().default('avtoTTN'),
  // «ТТН постачальника» - читается и хранится в задании (crmSupplierTtn) только для справки.
  // На выбор варианта не влияет: у поставщиков BOTH вариант выбирается по наличию ТТН в заявке.
  // TODO(review): поле можно убрать, если оно больше не нужно в CRM
  SALESDRIVE_FIELD_SUPPLIER_TTN: z.string().default('supplierTTN'),
  // «ID Автозамовлення» - сервис пишет сюда ID задания (признак, что заявка уже в сервисе)
  SALESDRIVE_FIELD_TASK_ID: z.string().default('iDAvtozamovlenna'),
  // Колонки, которые сервис заполняет в заявке (пусто - не пишем):
  // «Статус автозамовлення» - статус выполнения задания (список или текст)
  SALESDRIVE_FIELD_TASK_STATUS: z.string().optional(),
  // «Помилка автозамовлення» - текст ошибки / что мешает (текст)
  SALESDRIVE_FIELD_TASK_ERROR: z.string().optional(),
  // «Номер замовлення у постачальника» (текст): сервис пишет сюда номер заказа у поставщика, как только он известен
  // (не зависит от колонки статуса); пусто - не пишем
  SALESDRIVE_FIELD_SUPPLIER_ORDER: z.string().optional(),
  // «Коментар для постачальника» (текст): заполнен - уходит поставщику вместо комментария из вариантов / шаблона. Пусто - не читаем
  SALESDRIVE_FIELD_SUPPLIER_COMMENT: z.string().optional(),
  SALESDRIVE_FIELD_PROMO_DELIVERY: z.string().trim().min(1).default('akcijnaDostavka_2'),
  SALESDRIVE_FIELD_SITE: z.string().trim().min(1).default('sajt'),
  SALESDRIVE_FIELD_EXTERNAL_ID: z.string().trim().min(1).default('externalId'),

  // ===== Запись в SalesDrive =====
  // Нужен ключ с правом «Заявки - редагування» (можно тот же, если у него оба права)
  SALESDRIVE_WRITEBACK_ENABLED: bool.default(true),
  // put - PUT /api/orders/{id} {data}; legacy - POST /api/order/update/ {id, data}
  SALESDRIVE_UPDATE_MODE: z.enum(['put', 'legacy']).default('put'),
  // Отправлять ТТН в заявку CRM
  SALESDRIVE_PUSH_TTN: bool.default(true),
  // ID статусов заявки в CRM, которые ставить на событиях (пусто - статус не трогаем)
  SALESDRIVE_STATUS_ON_PLACED: z.coerce.number().int().positive().optional(),
  SALESDRIVE_STATUS_ON_TTN: z.coerce.number().int().positive().optional(),
  SALESDRIVE_STATUS_ON_FAILED: z.coerce.number().int().positive().optional(),
  // Как часто воркер отправляет очередь записи в CRM, сек
  SALESDRIVE_WRITER_INTERVAL_SEC: z.coerce.number().int().min(5).default(15),
  // ===== PDF ТТН из SalesDrive =====
  // Скачивать PDF ТТН Новой Почты из SalesDrive и сохранять в S3
  SALESDRIVE_TTN_PDF_ENABLED: bool.default(true),
  // Шаблон ссылки: {base} - SALESDRIVE_URL, {ttn} - номер ТТН
  // {delivery_code} - код страницы службы доставки (Настройки → PDF ТТН по способам доставки), для Новой почты по умолчанию nova-poshta
  SALESDRIVE_TTN_PDF_URL: z.string().default('{base}/{delivery_code}/print-marking/{ttn}/1/?formId=1'),
  // Передавать X-Api-Key при скачивании (если ссылка перестанет открываться без авторизации)
  SALESDRIVE_TTN_PDF_SEND_API_KEY: bool.default(false),
  SALESDRIVE_TTN_PDF_MAX_ATTEMPTS: z.coerce.number().int().min(1).max(50).default(10),

  // ===== Справочник Новой почты =====
  // Название отделения по коду (branchRef из заявки) - чтобы шаблон выбирал отделение / пункт по названию,
  // в том числе пункты без номера. false - не запрашивать (шаблон ищет по номеру)
  NOVAPOSHTA_LOOKUP_ENABLED: bool.default(true),
  // Ключ API Новой почты (кабинет НП → Настройки → Безопасность). Пусто - запрос без ключа (НП может отказать)
  NOVAPOSHTA_API_KEY: z.string().optional(),
  // Как часто загружать справочник отделений НП целиком, часов; 0 - не загружать по таймеру (только кнопкой в панели)
  NOVAPOSHTA_SYNC_INTERVAL_HOURS: z.coerce.number().min(0).max(720).default(24),
  // Пауза между страницами справочника, мс (НП ограничивает частоту запросов); при «To many requests» - повторы с паузой
  NOVAPOSHTA_PAGE_DELAY_MS: z.coerce.number().int().min(0).max(60_000).default(2000),
  // Сколько раз пытаться записать в CRM, прежде чем создать тикет
  SALESDRIVE_WRITE_MAX_ATTEMPTS: z.coerce.number().int().min(1).max(50).default(8),
  // Передавать filter[<SALESDRIVE_FIELD_AUTO_ORDER>][]=1 в запрос к CRM (только отмеченные заявки)
  SALESDRIVE_FILTER_AUTO_ORDER: bool.default(true),
  // Часовой пояс, в котором CRM ожидает даты фильтров
  SALESDRIVE_TIMEZONE: z.string().default('Europe/Kyiv'),
  // Глубина первого опроса (когда курсора ещё нет), часов
  SALESDRIVE_INITIAL_LOOKBACK_HOURS: z.coerce.number().int().positive().default(24),
  // Лимиты (с запасом относительно 10/100/1000 из документации SalesDrive)
  SALESDRIVE_LIMIT_PER_MIN: z.coerce.number().int().positive().default(9),
  SALESDRIVE_LIMIT_PER_HOUR: z.coerce.number().int().positive().default(90),
  SALESDRIVE_LIMIT_PER_DAY: z.coerce.number().int().positive().default(950),
  // Сколько запросов суточного лимита оставить автоматике: ручные запуски их не займут
  SALESDRIVE_MANUAL_RESERVE: z.coerce.number().int().min(0).default(200),
  // Ручной запуск синхронизации / отправки очереди / проверки отказов - не чаще раза в N секунд
  MANUAL_ACTION_MIN_INTERVAL_SEC: z.coerce.number().int().min(0).default(60),
  SALESDRIVE_PAGE_LIMIT: z.coerce.number().int().min(1).max(100).default(100),
  // Максимум страниц за один прогон синхронизации; не уложились - курсор не сдвигается, создаётся тикет
  SALESDRIVE_MAX_PAGES_PER_RUN: z.coerce.number().int().min(1).max(500).default(50),
  SALESDRIVE_TIMEOUT_MS: z.coerce.number().int().positive().default(20000),

  // ===== S3 =====
  // Для AWS endpoint не нужен; для MinIO / Cloudflare R2 / DO Spaces / Hetzner - указать
  S3_ENDPOINT: z.url().optional(),
  S3_REGION: z.string().default('eu-central-1'),
  S3_BUCKET: z.string().optional(),
  S3_ACCESS_KEY_ID: z.string().optional(),
  S3_SECRET_ACCESS_KEY: z.string().optional(),
  // true для MinIO и большинства S3-совместимых хранилищ
  S3_FORCE_PATH_STYLE: bool.default(false),
  // Если бакет публичный/за CDN - базовый URL; иначе отдаём подписанные ссылки
  S3_PUBLIC_URL: z.url().optional(),
  // Префикс ключей внутри бакета
  S3_KEY_PREFIX: z.string().default('auto-order'),
  // Время жизни подписанной ссылки, сек
  S3_PRESIGN_TTL_SEC: z.coerce.number().int().min(60).max(604800).default(3600),
  // Шифрование на стороне S3 (AES256) - для AWS; для MinIO без KMS выключить
  S3_SERVER_SIDE_ENCRYPTION: bool.default(true),
  UPLOAD_MAX_MB: z.coerce.number().positive().max(100).default(15),

  // ===== Telegram-бот =====
  // Токен от @BotFather. Не задан - бот не запускается
  TELEGRAM_BOT_TOKEN: z.string().optional(),
  // Telegram ID стартовых администраторов (через запятую). Такой пользователь пишет боту /start -
  // бот сам создаёт ему пользователя-админа сервиса и привязывает Telegram (панель и код не нужны).
  TELEGRAM_ADMIN_IDS: z
    .string()
    .default('')
    .transform(v => v.split(/[\s,;]+/).filter(Boolean).map(Number))
    .pipe(z.array(z.int().positive('TELEGRAM_ADMIN_IDS: только числовые Telegram ID'))),
  // polling - бот сам опрашивает Telegram (проще, не нужен публичный HTTPS);
  // webhook - Telegram шлёт обновления на TELEGRAM_WEBHOOK_URL (/api/telegram/webhook)
  TELEGRAM_MODE: z.enum(['polling', 'webhook']).default('polling'),
  TELEGRAM_WEBHOOK_URL: z.url().optional(),
  // Секрет заголовка X-Telegram-Bot-Api-Secret-Token для webhook
  TELEGRAM_WEBHOOK_SECRET: z.string().regex(/^[A-Za-z0-9_-]{16,256}$/).optional(),

  // ===== Задания =====
  // Таймаут ожидания ТТН от поставщика, минут
  TTN_TIMEOUT_MIN: z.coerce.number().int().positive().default(30),
  // Если BAS взял задание и пропал - через сколько минут вернуть его в очередь
  TASK_LOCK_TIMEOUT_MIN: z.coerce.number().int().positive().default(15),
  // Максимум автоматических попыток размещения
  TASK_MAX_ATTEMPTS: z.coerce.number().int().positive().default(3),
  // Пауза перед автоповтором после временной ошибки исполнителя (retryable), секунд; растёт с номером попытки
  // (попытка 1 - x1, 2 - x2 ...), не больше часа. 0 - без паузы (как раньше: задание сразу снова в выдаче)
  TASK_RETRY_DELAY_SEC: z.coerce.number().int().min(0).default(300),
  // Требовать claimToken от BAS во всех отчётах по заданию (включить после обновления BAS)
  CLAIM_TOKEN_REQUIRED: bool.default(false),
  // BAS не ответил за TASK_LOCK_TIMEOUT_MIN: true - вернуть в очередь (если заказ точно не размещён),
  // false - перевести в FAILED и разобраться вручную (безопасно: не будет второго заказа)
  STALE_LOCK_REQUEUE: bool.default(false),

  // ===== База товаров (плагин OpenCart product_lookup_api) и остатки нашего склада =====
  // Адрес эндпоинта целиком: https://tovarbase.com/index.php?route=extension/module/product_lookup_api
  // Не задан (или нет токена) - проверка выключена, задания идут BAS как раньше
  PRODUCT_LOOKUP_URL: z.url({ protocol: /^https?$/ }).optional(),
  // Токен API плагина (передаётся заголовком X-Api-Token, не в адресе - чтобы не попадал в логи)
  PRODUCT_LOOKUP_TOKEN: z.string().min(8).optional(),
  // Как искать: auto - сначала по артикулу, не найденное - повторно по модели; sku - только артикул; model - только модель
  PRODUCT_LOOKUP_BY: z.enum(['auto', 'sku', 'model']).default('auto'),
  // Имя поля остатка на нашем складе в ответе (вкладка «Доп. поля» плагина)
  PRODUCT_LOOKUP_STOCK_FIELD: z.string().regex(/^[A-Za-z0-9_]+$/).default('own_stock_qty'),
  // Поле наличия у поставщика в ответе плагина (стандартное quantity товара OpenCart). Только для информации оператору
  PRODUCT_LOOKUP_SUPPLIER_FIELD: z.string().regex(/^[A-Za-z0-9_]+$/).default('quantity'),
  // Поле с ID поставщика товара в ответе базы. Если база включена, поставщик берётся только отсюда
  // (поле CRM «Постачальник» не используется); сопоставление - «ID в базе товаров» в карточке поставщика
  PRODUCT_LOOKUP_SUPPLIER_ID_FIELD: z.string().regex(/^[A-Za-z0-9_]+$/).default('supplier_id'),
  // Когда отдавать решение оператору: any - есть хоть 1 шт. на складе, enough - хватает на всё количество позиции
  PRODUCT_LOOKUP_STOCK_RULE: z.enum(['any', 'enough']).default('any'),
  // Сколько значений в одном запросе (не больше «Макс. значений» в настройках плагина, по умолчанию 50)
  PRODUCT_LOOKUP_BATCH: z.coerce.number().int().min(1).max(500).default(50),
  PRODUCT_LOOKUP_TIMEOUT_MS: z.coerce.number().int().min(1000).max(120_000).default(15_000),
  // Как часто проверять новые задания, сек
  PRODUCT_LOOKUP_INTERVAL_SEC: z.coerce.number().int().min(5).max(3600).default(20),
  // После скольких неудачных попыток подряд создать тикет «База товаров недоступна» (задания при этом ждут)
  PRODUCT_LOOKUP_ALERT_AFTER: z.coerce.number().int().min(1).max(100).default(3),

  // ===== BlackBox (blackbox.net.ua) - чёрный список покупателей, которые не забрали наложенный платёж =====
  // Ключ API из личного кабинета BlackBox. Не задан - проверка выключена
  BLACKBOX_API_KEY: z.string().min(8).optional(),
  // Адрес API v1 (поиск): GET {url}?data={json}
  BLACKBOX_URL: z.url({ protocol: /^https?$/ }).default('https://blackbox.net.ua/api'),
  // Адрес API v2 (добавление отзыва о покупателе): POST {url}, поля формой
  BLACKBOX_URL_V2: z.url({ protocol: /^https?$/ }).default('https://blackbox.net.ua/api_v2'),
  // Что делать, если покупатель найден: hold - задание ждёт решения оператора, flag - только пометка и тикет, задание идёт BAS
  BLACKBOX_ACTION: z.enum(['hold', 'flag']).default('hold'),
  // Сколько невыкупов (записей в BlackBox) нужно для действия: 1 - любой
  BLACKBOX_MIN_TRACKS: z.coerce.number().int().min(1).max(100).default(1),
  // Каких покупателей проверять: all - всех, cod - только с наложенным платежом (сумма к оплате больше предоплаты)
  BLACKBOX_CHECK: z.enum(['all', 'cod']).default('all'),
  // Сколько часов хранить ответ по телефону (повторные заказы не тратят лимит запросов BlackBox)
  BLACKBOX_CACHE_HOURS: z.coerce.number().int().min(0).max(24 * 30).default(24),
  BLACKBOX_TIMEOUT_MS: z.coerce.number().int().min(1000).max(60_000).default(10_000),
  BLACKBOX_INTERVAL_SEC: z.coerce.number().int().min(5).max(3600).default(20),
  // Предупредить (тикет), когда в BlackBox осталось меньше стольких запросов
  BLACKBOX_LOW_QUERIES: z.coerce.number().int().min(0).default(50),
  // После скольких неудачных попыток подряд - тикет «BlackBox недоступен» (задания при этом ждут)
  BLACKBOX_ALERT_AFTER: z.coerce.number().int().min(1).max(100).default(3),

  // ===== ИИ-помощник для шаблонов (панель → шаблон поставщика → «ИИ-помощник») =====
  // anthropic - Claude (api.anthropic.com), openai - любой OpenAI-совместимый API (OpenAI, OpenRouter, локальная модель)
  AI_PROVIDER: z.enum(['anthropic', 'openai']).default('anthropic'),
  // Ключ API провайдера. Не задан - помощник выключен (тестер селекторов работает и без него)
  AI_API_KEY: z.string().min(8).optional(),
  // Модель: для anthropic по умолчанию claude-sonnet-5-5; для openai укажите обязательно
  AI_MODEL: z.string().min(1).optional(),
  // Свой адрес API (прокси, OpenRouter, локальная модель). По умолчанию - официальный адрес провайдера
  AI_BASE_URL: z.url({ protocol: /^https?$/ }).optional(),
  // Максимум токенов ответа (шаблон целиком может быть большим)
  AI_MAX_TOKENS: z.coerce.number().int().min(1000).max(64_000).default(8000),
  AI_TIMEOUT_MS: z.coerce.number().int().min(5000).max(600_000).default(180_000),
  // Сколько символов HTML страницы поставщика передавать модели (лишнее обрезается)
  AI_MAX_HTML_CHARS: z.coerce.number().int().min(1000).max(500_000).default(80_000),
  // Лимит запросов к помощнику на пользователя за час (расход денег на API)
  AI_RATE_PER_HOUR: z.coerce.number().int().min(1).max(10_000).default(60)
}).superRefine((e, ctx) => {
  // Webhook Telegram без секрета принимал бы поддельные обновления
  if (e.TELEGRAM_MODE === 'webhook') {
    if (!e.TELEGRAM_WEBHOOK_URL) ctx.addIssue({ code: 'custom', path: ['TELEGRAM_WEBHOOK_URL'], message: 'обязателен при TELEGRAM_MODE=webhook' });
    if (!e.TELEGRAM_WEBHOOK_SECRET) ctx.addIssue({ code: 'custom', path: ['TELEGRAM_WEBHOOK_SECRET'], message: 'обязателен при TELEGRAM_MODE=webhook' });
  }
  // Для OpenAI-совместимого API модели по умолчанию нет
  if (e.AI_API_KEY && e.AI_PROVIDER === 'openai' && !e.AI_MODEL) {
    ctx.addIssue({ code: 'custom', path: ['AI_MODEL'], message: 'обязателен при AI_PROVIDER=openai' });
  }
  // Половина настроек базы товаров - почти наверняка ошибка: проверка молча не включится
  if (Boolean(e.PRODUCT_LOOKUP_URL) !== Boolean(e.PRODUCT_LOOKUP_TOKEN)) {
    ctx.addIssue({
      code: 'custom',
      path: [e.PRODUCT_LOOKUP_URL ? 'PRODUCT_LOOKUP_TOKEN' : 'PRODUCT_LOOKUP_URL'],
      message: 'база товаров: задайте и PRODUCT_LOOKUP_URL, и PRODUCT_LOOKUP_TOKEN (или ни одного)'
    });
  }
});

// Пустые значения в .env (VAR=) считаем незаданными - сработают значения по умолчанию
const rawEnv = Object.fromEntries(Object.entries(process.env).filter(([, v]) => v !== undefined && v.trim() !== ''));
const parsed = envSchema.safeParse(rawEnv);

if (!parsed.success) {
  console.error(
    'Invalid environment variables:\n' + z.prettifyError(parsed.error)
  );
  process.exit(1);
}

// Ключи-примеры из .env.example: в production - ошибка старта, в разработке - предупреждение
const weak: string[] = [];
if (/^(.)\1+$/.test(parsed.data.ENCRYPTION_KEY)) weak.push('ENCRYPTION_KEY состоит из одного повторяющегося символа');
if (/change-me/i.test(parsed.data.JWT_ACCESS_SECRET) || /^(.)\1+$/.test(parsed.data.JWT_ACCESS_SECRET)) {
  weak.push('JWT_ACCESS_SECRET - значение-пример');
}
if (weak.length) {
  const msg = `Небезопасные ключи (сгенерируйте: openssl rand -hex 32): ${weak.join('; ')}`;
  if (parsed.data.NODE_ENV === 'production') {
    console.error(msg);
    process.exit(1);
  }
  console.warn(`[env] ${msg}`);
}

// TRUST_PROXY не задан явно в production - частая ошибка деплоя за nginx
if (parsed.data.NODE_ENV === 'production' && rawEnv.TRUST_PROXY === undefined) {
  console.warn(
    '[env] TRUST_PROXY не задан (по умолчанию false). Если сервис стоит за nginx/прокси, все клиенты будут видны ' +
      'под IP прокси: общий лимит входа, блокировки и белые списки IP ключей перестанут работать. Задайте TRUST_PROXY (см. README)'
  );
}

/** TRUST_PROXY -> значение для app.set('trust proxy'): false/true, число хопов или строка (loopback, IP/CIDR через запятую) */
function parseTrustProxy(v: string): boolean | number | string {
  const t = v.trim().toLowerCase();
  if (t === '' || t === 'false') return false;
  if (t === 'true') return true;
  if (/^\d+$/.test(t)) return Number(t);
  return v.split(',').map(x => x.trim()).filter(Boolean).join(',');
}

export const env = {
  ...parsed.data,
  TRUST_PROXY: parseTrustProxy(parsed.data.TRUST_PROXY),
  COOKIE_SECURE: parsed.data.COOKIE_SECURE ?? parsed.data.NODE_ENV === 'production'
};
export type Env = typeof env;
