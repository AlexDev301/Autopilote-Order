# Auto Order - backend

Сервис автоматического размещения заказов у поставщиков: забирает задания из SalesDrive, отдаёт их исполнителю, принимает результат, ждёт ТТН, создаёт тикеты на ошибки.


> Полное описание всех эндпоинтов API - [`docs/API.md`](docs/API.md).

## Запуск

```bash
npm install
cp .env.example .env         # заполнить DATABASE_URL, JWT_ACCESS_SECRET, ENCRYPTION_KEY, SALESDRIVE_API_KEY
npm run db:migrate           # применить миграции (prisma migrate deploy)
npm run db:generate
npm run db:encrypt-existing  # один раз: зашифровать данные, записанные до включения шифрования
npm run dev
```

Секреты: `openssl rand -hex 32` - отдельно для `JWT_ACCESS_SECRET` и `ENCRYPTION_KEY`.
`ENCRYPTION_KEY` после включения 2FA менять нельзя - секреты 2FA перестанут расшифровываться.

Первый администратор:
- консолью сервера: `npm run user:create-admin -- <email> <логин>` (пароль - из stdin, с клавиатуры, или сгенерируется и покажется один раз);
- или по HTTP, только если в `.env` задан `BOOTSTRAP_TOKEN`: `POST /api/auth/register` с заголовком `X-Bootstrap-Token: <BOOTSTRAP_TOKEN>` (работает, пока пользователей нет).

Дальше пользователей создаёт только ADMIN.

### Перед первым запуском в production

1. **`TRUST_PROXY` - задайте явно.** Если сервис стоит за nginx/балансировщиком, а `TRUST_PROXY` не задан, все клиенты
   видны под одним IP (прокси): общий лимит `AUTH_RATE_LIMIT_PER_MIN` на всех, блокировка входа всем после ошибок любых людей,
   API-ключи с `allowedIps` перестают пускать исполнителя. Сервис предупредит в логе: на старте (production без явного `TRUST_PROXY`)
   и при первом запросе с `X-Forwarded-For`, пока `TRUST_PROXY=false`.
   - nginx на этой же машине → `TRUST_PROXY=loopback` и конфиг ниже;
   - прокси нет → `TRUST_PROXY=false`.
2. В nginx заголовок **перезаписывается**: `proxy_set_header X-Forwarded-For $remote_addr;` (не `$proxy_add_x_forwarded_for`).
3. Ключи `JWT_ACCESS_SECRET` и `ENCRYPTION_KEY` - свои (`openssl rand -hex 32`), значения-примеры в production не стартуют.

### За прокси (nginx)

```nginx
location / {
  proxy_pass http://127.0.0.1:3000;
  proxy_set_header X-Forwarded-For $remote_addr;   # именно перезапись, не $proxy_add_x_forwarded_for
  proxy_set_header X-Forwarded-Proto $scheme;
}
```
и `TRUST_PROXY=loopback`. Без прокси - `TRUST_PROXY=false` (по умолчанию): заголовок `X-Forwarded-For` игнорируется,
иначе по нему можно было бы обойти белый список IP у API-ключа и лимиты входа.

### Docker и Coolify

В корне проекта (рядом с папками `backend/` и `frontend/`) - `docker-compose.yml`: `postgres` (база), `backend` (API, синхронизация
с CRM, Telegram-бот, фоновые проверки) и `panel` (панель на nginx; `/api/` передаёт бэкенду внутри сети Docker). Домен нужен
только панели: API доступно на том же домене по `/api/`, бэкенд наружу не открыт.

**Coolify:**
1. DNS: A-запись домена (например `auto.example.com`) на IP сервера Coolify.
2. Coolify → проект → **+ New → Docker Compose** (из Git-репозитория), Docker Compose Location: `/docker-compose.yml`.
3. Сервис **panel → Domains**: `https://auto.example.com` (HTTPS-сертификат Coolify выпустит сам). У `backend` и `postgres` домен не ставить.
4. **Environment Variables** (Coolify покажет все переменные из compose):
   - обязательно `JWT_ACCESS_SECRET` и `ENCRYPTION_KEY` (`openssl rand -hex 32`, разные). **Переносите базу - `ENCRYPTION_KEY`
     тот же, что был**, иначе зашифрованные данные (телефоны, адреса, пароли поставщиков, 2FA) не расшифруются;
   - `SALESDRIVE_API_KEY`, поля SalesDrive, S3, Telegram, база товаров и остальное - как в `.env.example`.
     Пустое значение = значение по умолчанию сервиса;
   - `SERVICE_PASSWORD_POSTGRES` (пароль базы) и `SERVICE_URL_PANEL` (адрес панели, из него - `CORS_ORIGIN`) Coolify создаёт сам;
   - `TRUST_PROXY` по умолчанию `uniquelocal` (прокси Coolify и nginx панели во внутренней сети Docker) - менять не нужно.
     Если перед сервером ещё и Cloudflare с проксированием, IP клиентов будут адресами Cloudflare.
5. **Deploy.** При каждом старте `backend` применяет новые миграции (`prisma migrate deploy`, уже применённые пропускаются).
   Отключить: `RUN_MIGRATIONS=false` (тогда вручную: `npx prisma migrate deploy` в терминале контейнера backend).
6. Первый администратор: Coolify → backend → **Terminal**: `node dist/scripts/create-admin.js you@example.com admin`
   (пароль спросит; Enter - сгенерирует и покажет один раз). Или `BOOTSTRAP_TOKEN` и `POST /api/auth/register`.
7. Telegram: по умолчанию `TELEGRAM_MODE=polling` (ничего настраивать не нужно). Webhook:
   `TELEGRAM_MODE=webhook`, `TELEGRAM_WEBHOOK_URL=https://auto.example.com/api/telegram/webhook`, `TELEGRAM_WEBHOOK_SECRET`.
8. Исполнитель (BAS / Runner) подключается к `https://auto.example.com/api` со своим API-ключом.

**Перенос существующей базы:** на старом сервере `pg_dump -Fc -d <база> -f autoorder.dump`; в Coolify остановите `backend`,
скопируйте дамп в контейнер `postgres` и выполните
`pg_restore --clean --if-exists --no-owner -U autoorder -d autoorder autoorder.dump`, затем запустите `backend` -
он применит только недостающие миграции. Своя внешняя база вместо контейнера: замените строку `DATABASE_URL`
в `docker-compose.yml` (и уберите сервис `postgres`).

**Без Coolify** (любой сервер с Docker Compose 2.25+): в корне создайте `.env` с `SERVICE_PASSWORD_POSTGRES`, `SERVICE_URL_PANEL`
(`https://ваш-домен`), `JWT_ACCESS_SECRET`, `ENCRYPTION_KEY` и нужными переменными, затем `docker compose up -d --build`.
Панель слушает порт 80 контейнера `panel` - опубликуйте его (`ports: ["80:80"]`) или поставьте перед ним свой прокси с HTTPS.

Файлы: `backend/Dockerfile`, `backend/docker-entrypoint.sh`, `frontend/Dockerfile`, `frontend/deploy/nginx.docker.conf.template`.
`prisma` и `dotenv` перенесены в обычные зависимости: миграции применяются из рабочего образа.

### Тесты

```bash
# отдельная тестовая БД (никогда не рабочая!)
DATABASE_URL=$DATABASE_URL_TEST npx prisma migrate deploy
DATABASE_URL_TEST=postgresql://... npm test
```
Без `DATABASE_URL_TEST` тесты с БД пропускаются.

## Шифрование и хэширование

| Что | Как | Почему |
|---|---|---|
| Пароли пользователей | bcrypt, cost 12 | проверяем, но не читаем |
| API-ключи | bcrypt, cost 10; поиск по открытому `prefix` | проверяем, но не читаем |
| Refresh-токены | bcrypt; формат `<selector>.<secret>` | проверяем, но не читаем |
| ФИО, телефон, адрес, комментарий покупателя; исходный JSON из CRM | AES-256-GCM (`ENCRYPTION_KEY`) | Исполнитель должен прочитать, чтобы оформить заказ |
| Логин/пароль кабинета поставщика, cookies исполнителя | AES-256-GCM | Исполнитель должен войти в кабинет |
| Секрет 2FA | AES-256-GCM | нужен для проверки кода |
| Файлы в S3 | SSE AES256 на стороне S3, приватный бакет, подписанные ссылки | |

bcrypt - одностороннее хэширование, расшифровать его нельзя, поэтому данные, которые нужно читать обратно, шифруются AES.
Поиск по телефону идёт по «слепому индексу» (HMAC-SHA256), поиска по части ФИО больше нет - имя в базе зашифровано.
Значения без префикса `v1.` считаются старыми открытыми данными и читаются как есть; `npm run db:encrypt-existing` шифрует их.
**`ENCRYPTION_KEY` нельзя потерять или поменять** - без него зашифрованные данные не прочитать.

## Аутентификация

Два способа, в любом защищённом запросе:

| Кто | Заголовок | Права |
|---|---|---|
| Панель (React) | `Authorization: Bearer <accessToken>` | роль `ADMIN` / `OPERATOR` |
| Исполнитель, сервисы | `X-API-Key: ao_xxxxxxxx_...` (или `Authorization: ApiKey ...`) | scopes ключа |

### JWT

- access-токен живёт 15 мин (`JWT_ACCESS_TTL`), приходит в теле ответа.
- refresh-токен - в httpOnly cookie `ao_rt` (path `/api/auth`), 30 дней. Ротация при каждом `/refresh`.
  Пришёл уже заменённый токен, а его преемник ещё ни разу не использовался - значит, ответ с новой cookie не дошёл
  (две вкладки, обрыв сети, сон ноутбука): сервис выдаёт новую пару, сессия живёт. Если преемник уже использован - это повтор
  украденного токена, гасится вся цепочка. Раньше в первом случае гасилась вся цепочка - выкидывало из панели во всех вкладках.
- Вкладки панели делят свежий access-токен через BroadcastChannel и обновляют его по очереди (Web Locks); при отказе refresh - одна
  повторная попытка через 0,5 с (другая вкладка могла как раз получить новую cookie).
- Пароли - bcrypt (12 раундов). Перебор: `LOGIN_MAX_FAILS` (5) неудачных входов за 15 мин с одного IP на пользователя → 429 для этого IP;
  общий порог на пользователя - ×4 (перебор с одного IP не блокирует владельцу вход с другого).
- `/auth/login`, `/2fa/verify`, `/refresh`, `/register` - не больше `AUTH_RATE_LIMIT_PER_MIN` (20) запросов в минуту с IP.
- TOTP-код нельзя использовать повторно. Снятие 2FA и смена роли завершают все сессии; роль проверяется по БД, а не по токену.
- На фронте: `fetch(..., { credentials: 'include' })` для `/auth/*`.

| Метод | Путь | Описание |
|---|---|---|
| POST | `/api/auth/register` | `{email, username, password, role?}` |
| POST | `/api/auth/login` | `{login, password}` → `{accessToken, user}` или `{twoFactorRequired, challengeToken}` |
| POST | `/api/auth/2fa/verify` | `{challengeToken, code}` → токены |
| POST | `/api/auth/refresh` | cookie (или `{refreshToken}`) |
| POST | `/api/auth/logout` · `/logout-all` | выход / со всех устройств |
| GET | `/api/auth/me` · `/sessions` | профиль, активные сессии |
| POST | `/api/auth/change-password` | `{currentPassword, newPassword}` |
| POST | `/api/auth/2fa/setup` → `/2fa/enable {code}` · `/2fa/disable {password, code}` | TOTP (Google Authenticator и т.п.), `otpauthUrl` для QR |
| GET/PATCH | `/api/users`, `/api/users/:id` | ADMIN: список, `{role, isBanned}` |

### API-ключи (только ADMIN)

Ключ показывается **один раз** при создании/перевыпуске, в БД хранится только SHA-256.

| Метод | Путь | Описание |
|---|---|---|
| GET | `/api/api-keys/scopes` | список доступных прав |
| GET | `/api/api-keys` | список (без секретов), `?includeRevoked=true` |
| POST | `/api/api-keys` | создать |
| PATCH | `/api/api-keys/:id` | изменить настройки |
| POST | `/api/api-keys/:id/regenerate` | перевыпуск, старое значение сразу перестаёт работать |
| DELETE | `/api/api-keys/:id` | отозвать (запись остаётся для аудита) |
| GET | `/api/api-keys/whoami` | по самому ключу - проверить ключ и права |

Настройки ключа:
```json
{
  "name": "Исполнитель #1",
  "description": "Основной сервер исполнителя",
  "scopes": ["orders:read", "orders:write", "tickets:write"],
  "allowedIps": ["1.2.3.4", "10.0.0.0/8"],
  "rateLimitPerMinute": 120,
  "expiresInDays": 365,
  "isActive": true
}
```
Права: `*`, `orders:read|write`, `tickets:read|write`, `products:read|write`, `dictionaries:read|write`, `crm:sync`, `files:read|write`, `suppliers:read`, `suppliers:credentials`.

Без `scopes` ключ получает всё, что нужно исполнителю: задания, тикеты, справочники, файлы, доступы поставщиков.

## Опрос SalesDrive

Фоновый поллер (`src/modules/crm/crm-poller.ts`) раз в `intervalSec` (по умолчанию 180 с) вызывает
`GET {SALESDRIVE_URL}/api/order/list/` с заголовком `X-Api-Key` и фильтрами:

```
filter[updateAt][from]=<время прошлого прогона − 2 мин>   (формат "YYYY-MM-DD HH:mm:ss", Europe/Kyiv)
filter[avtozamovlenna_2][]=1
page=N&limit=100
```

- Курсор хранится в БД (`crm_sync_state`), первый прогон смотрит на 24 ч назад.
- За прогон читается не больше `SALESDRIVE_MAX_PAGES_PER_RUN` (50) страниц по `SALESDRIVE_PAGE_LIMIT` (100) заявок.
  Сортировку SalesDrive задать нельзя (в API нет параметра), поэтому **неполный прогон курсор не сдвигает**: следующий пройдёт
  то же окно заново (неизменённые заявки пропускаются), а сервис создаёт тикет HIGH `crm:sync:incomplete` -
  увеличьте `SALESDRIVE_MAX_PAGES_PER_RUN` или сузьте фильтры.
- Ручные запуски (синхронизация, отправка очереди, проверка отказов) не могут занять последние `SALESDRIVE_MANUAL_RESERVE` (200) запросов суток - они для автоматики.
- Заявка с дробным количеством, без цены или с отрицательной ценой не выдаётся исполнителю (цена 0 - подарок/акция - допустима) (`dataIssue`, тикет MEDIUM). Одна «битая» заявка не останавливает синхронизацию остальных (тикет `crm:order-failed`).
- Лимиты SalesDrive (10/мин, 100/ч, 1000/сутки) соблюдаются через журнал запросов в БД - переживает перезапуск. По умолчанию с запасом: 9/90/950. Интервал меньше 90 с API не даст выставить: при 1000 запросах в сутки чаще не получится.
- Поля заявки в SalesDrive:

  | Поле CRM | Ключ API | Переменная | Смысл |
  |---|---|---|---|
  | Автозамовлення | `avtozamovlenna_2` | `SALESDRIVE_FIELD_AUTO_ORDER` | передать заявку в сервис |
  | Авто ТТН | `avtoTTN` | `SALESDRIVE_FIELD_SETUP_TTN` | ставить ТТН на маркетплейс |
  | ТТН постачальника | `supplierTTN` | `SALESDRIVE_FIELD_SUPPLIER_TTN` | только для справки; у поставщиков «оба варианта» вариант выбирается по ТТН в заявке |
  | ID Автозамовлення | `iDAvtozamovlenna` | `SALESDRIVE_FIELD_TASK_ID` | сервис пишет сюда ID задания |

- Заявка с «Автозамовлення» → задание `NEW`. Заявка без галочки игнорируется; если галочку сняли у ещё не взятого задания → `CANCELED`, вернули → снова `NEW`.
- Значения чекбоксов `1/"1"/true/"Так"/[id]` считаются «включено».
- Ошибка CRM → тикет (`CRITICAL` при неверном ключе), без дублей, пока тикет открыт.

| Метод | Путь | Описание |
|---|---|---|
| GET | `/api/crm/sync/status` | состояние, курсор, расход лимитов |
| POST | `/api/crm/sync/run` | прогнать сейчас (ADMIN или ключ `crm:sync`; не чаще раза в `MANUAL_ACTION_MIN_INTERVAL_SEC`, иначе 429) |
| PATCH | `/api/crm/sync/settings` | ADMIN: `{enabled, intervalSec, extraFilters, resetCursor}` |
| GET | `/api/crm/sync/test` | ADMIN: одна заявка как есть - посмотреть реальные имена полей |

### Адресная доставка и «Обновить из CRM»

- Адресная доставка Новой почты (`ord_delivery_data.type = WarehouseDoors`): отделения нет, адрес приходит частями
  (`streetName`, `house`, `flat`). Сервис сохраняет вид доставки (`deliveryKind`: `BRANCH` / `DOORS` / `POSTOMAT`),
  улицу, дом и квартиру (зашифрованы) и общий адрес «вул. Садова, 98а, кв. 4». В шаблоне - `delivery.kind`,
  `delivery.street`, `delivery.house`, `delivery.flat`, `delivery.address` и условие IF
  `"when": {"deliveryKind": ["DOORS"]}`. Миграция `20261224200000_delivery_address_parts`. Заявки, пришедшие раньше,
  обновятся при следующем изменении в CRM или кнопкой «Обновить из CRM».
- Отделение Новой почты по названию: из заявки сохраняются коды `cityRef` и `branchRef`. Справочник отделений НП
  загружается целиком (`getWarehouses` постранично) раз в `NOVAPOSHTA_SYNC_INTERVAL_HOURS` (по умолчанию 24 ч) и кнопкой
  (Настройки → Справочник Новой почты) в таблицу `np_warehouses`; закрытые отделения удаляются. Шаблон берёт название по
  `branchRef` из базы - такое же, как в списках отделений на сайтах: «Пункт приймання-видачі (до 30 кг): вул. Центральна, 34а
  (маг. "Родинний Маркет")». В API НП при сборке плана сервис идёт только за отделением, которого ещё нет в базе.
  В шаблоне - `delivery.branchName` (ввести в поиск) и `delivery.branchPrefix` (начало до кавычки или апострофа - для
  XPath `starts-with`), условие IF `"when": {"filled": ["delivery.branchName"]}` (с `"not": true` - запасной путь по номеру).
  Ключ - `NOVAPOSHTA_API_KEY`. Миграции `20261224300000_np_branch_name`, `20261224400000_np_directory`.
  API панели: `GET /api/novaposhta/status`, `POST /api/novaposhta/sync` (в фоне, 202), `GET /api/novaposhta/warehouses?q=`.
- Город по коду: справочник населённых пунктов НП (`getCities`) загружается вместе с отделениями (`np_cities`).
  По `cityRef` из заявки - строка, как в списке городов Opt-Drop: `delivery.cityLabel` = «Томилівка (село) Київська
  область» (название + тип + область), `delivery.cityLabelPrefix` - для XPath `starts-with`. Выбирает точно, в т.ч.
  сёла-тёзки из разных областей; нет строки - выбор по названию, как раньше. Миграция `20261224600000_np_cities`.
- Ещё переменные доставки: `delivery.streetName` - улица без «вул.»/«просп.» (для поиска в списке улиц),
  `delivery.houseSuffix` - не цифровая часть дома («а» в 98а; для `when.filled`, если поле «дом» на сайте только для цифр),
  `delivery.postIndex` - почтовый индекс (Укрпочта: поле индекса из заявки или пятизначный номер отделения).
  Миграция `20261224500000_delivery_post_index`.
- «Обновить из CRM» (карточка задания, бот: «🔄 Обновить из CRM», `POST /api/orders/:id/crm-resync`) - загрузить заявку
  заново по ID, даже если в CRM она не менялась. Задание у исполнителя не меняется - как при обычной синхронизации.

### Статус автозаказа в колонке CRM

Сервис ведёт в заявке колонку со статусом выполнения задания (и, если нужно, текст ошибки и номер заказа у поставщика).
Создайте в SalesDrive поля заявки и впишите их ключи API в `.env`:

| Поле в SalesDrive | Тип | Переменная |
|---|---|---|
| Статус автозамовлення | список (или текст) | `SALESDRIVE_FIELD_TASK_STATUS` |
| Помилка автозамовлення | текст | `SALESDRIVE_FIELD_TASK_ERROR` (необязательно) |
| Номер замовлення у постачальника | текст | `SALESDRIVE_FIELD_SUPPLIER_ORDER` (необязательно) |

Номер заказа у поставщика пишется отдельно от статуса: как только он появился или изменился (шаблон прочитал его после
оформления, исправили в панели), даже если колонка статуса не указана. Уже записанный номер повторно не отправляется
(`orders.crm_supplier_order_id`, миграция `20261224000000_crm_supplier_order`).

Значения статуса (опции списка):

| Код | Значение в CRM | Когда |
|---|---|---|
| QUEUED | В черзі | задание ждёт исполнителя |
| NO_SUPPLIER | Не визначено постачальника | у товаров нет поставщика или их несколько |
| WAITING_CRM_TTN | Очікує ТТН у CRM | отправка по нашей ТТН, а ТТН в заявке нет |
| WAITING_TTN_PDF | Очікує PDF ТТН | поставщику нужен PDF, скачивается |
| PROCESSING | Оформлюється у постачальника | Исполнитель оформляет заказ |
| WAITING_SUPPLIER_TTN | Розміщено, очікує ТТН постачальника | размещено, ждём ТТН от поставщика |
| SETTING_MARKETPLACE_TTN | ТТН отримано, встановлюється на маркетплейс | Авто ТТН |
| **PLACED** | **Успішно розміщено** | всё готово |
| OUT_OF_STOCK | Немає товару у постачальника | нет в наличии / не найден |
| PRICE_CHANGED | Змінилась ціна у постачальника | цена отличается |
| AUTH_FAILED | Помилка авторизації у постачальника | не удалось войти в кабинет |
| SITE_CHANGED | Змінився сайт постачальника | нужно поправить шаблон |
| TTN_TIMEOUT | Не отримано ТТН від постачальника | поставщик не дал ТТН вовремя |
| MARKETPLACE_FAILED | Помилка встановлення ТТН на маркетплейс | |
| FAILED | Помилка розміщення | другая ошибка |
| REFUSED | Відмова покупця | покупатель отказался (мониторинг отказов) |
| CANCELED | Скасовано | задание снято |

Если поле - **список**, SalesDrive ждёт ID опции: сопоставьте коды с ID опций
`PATCH /api/crm/sync/settings {"taskStatusValues": {"QUEUED": 11, "PLACED": 12, ...}}`. Без сопоставления пишется текст значения (подходит для текстового поля).
`GET /api/crm/task-statuses` - список кодов, значений и текущего сопоставления.

Статус пересчитывается воркером записи (раз в `SALESDRIVE_WRITER_INTERVAL_SEC`) и уходит в CRM только при изменении; несколько изменений подряд схлопываются в один запрос.

### Запись в SalesDrive

Сервис сам обновляет заявку через `PUT /api/orders/{id}`, поля - в корне тела: `{"iDAvtozamovlenna": "12", "statusAvtozakaza": "...", "statusId": 3, "novaposhta": {"ttn": "..."}}`
(запасной вариант - `SALESDRIVE_UPDATE_MODE=legacy`: `POST /api/order/update/` с `{"id", "data"}`).

> **Исправлено:** раньше PUT уходил с обёрткой `{"data": {...}}`. SalesDrive отвечал «успешно», но поля не менял,
> поэтому в журнале было «Отправлено», а `iDAvtozamovlenna` и статус в заявке не появлялись.
> После обновления один раз нажмите в панели **CRM → Запись в CRM → «Записать всё заново»** (`POST /api/crm/outbox/resend-all`):
> сервис заново поставит в очередь ID задания и статус для всех заявок, ТТН - только номер, без смены статуса заявки.
Ключу SalesDrive нужно право **«Заявки - редагування»** (кроме «читання»).

| Событие | Что пишется в заявку |
|---|---|
| Заявка принята сервисом | `iDAvtozamovlenna` = ID задания |
| Изменился статус задания | колонка «Статус автозамовлення» (+ ошибка, номер заказа у поставщика) - см. выше |
| Заказ размещён у поставщика | `statusId` = `SALESDRIVE_STATUS_ON_PLACED` (если задан) |
| Получена ТТН | `novaposhta / ukrposhta / meest / rozetka_delivery: {ttn}` + `statusId` = `SALESDRIVE_STATUS_ON_TTN` |
| Ошибка (размещение, маркетплейс, нет ТТН 30 мин, исполнитель пропал) | `statusId` = `SALESDRIVE_STATUS_ON_FAILED` |

Служба доставки для ТТН берётся из заявки (`ord_delivery_data.provider`), исполнитель может передать её явно: `carrier` в `/orders/:id/ttn`.
Город/отделение/адрес Новой Почты и Укрпочты по API SalesDrive менять нельзя - сервис их не трогает.

Записи идут через очередь `crm_outbox`: ответ исполнителю не ждёт CRM, изменения не теряются при сбоях и лимитах.
Записи одной заявки уходят строго по порядку. Временные ошибки - повтор с нарастающей паузой (30 с … 1 ч, до `SALESDRIVE_WRITE_MAX_ATTEMPTS`),
400/403/404 - сразу `FAILED` + тикет. Если в CRM пропал наш `iDAvtozamovlenna`, сервис запишет его снова (не чаще раза в 6 ч).
Запросы на запись считаются в те же лимиты SalesDrive, что и опрос.

| Метод | Путь | Описание |
|---|---|---|
| GET | `/api/crm/outbox?status=PENDING|SENT|FAILED&orderId=` | очередь + счётчики |
| POST | `/api/crm/outbox/flush` | отправить сейчас |
| POST | `/api/crm/outbox/:id/retry` | ADMIN: повторить проваленную запись |
| POST | `/api/crm/outbox/resend-all` | ADMIN: заново записать в CRM ID задания, статус автозаказа и ТТН всех заявок → `{orders, taskIds, ttns, statusesQueued}` |

`extraFilters` - любые фильтры SalesDrive, например `{"statusId": [1, 2], "organizationId": 3}`.

## Задания (orders) - сценарий исполнителя

```
NEW ──claim──▶ PROCESSING ──placement ok──▶ WAITING_TTN ──ttn──▶ COMPLETED          (SUPPLIER_TTN)
                   │                     └──(OWN_TTN: ТТН уже есть)──▶ COMPLETED / TTN_RECEIVED
                   │                            │            └─(setupTransportNumber)─▶ TTN_RECEIVED ──marketplace──▶ COMPLETED
                   └─placement fail─▶ FAILED ◀──┘ (30 мин без ТТН)                                      └─fail─▶ FAILED
```

### ⚠️ Изменения API для BAS (claimToken, heartbeat)

> BAS здесь - любой исполнитель (Runner): скрипт BAS или программа на Python/Playwright. API для них одно,
> инструкция - `docs/RUNNER.md` (раньше `docs/BAS_AGENT.md`). В панели и сообщениях он называется «исполнитель».

1. **`POST /api/orders/claim`** возвращает поле верхнего уровня **`claimToken`** (UUID) - уникальный на каждую выдачу задания.
2. **Во всех отчётах по заданию** передавайте его заголовком **`X-Claim-Token: <claimToken>`** (или полем `claimToken` в JSON-теле):
   `/placement`, `/unavailable`, `/ttn`, `/marketplace`, `/ttn-file` (multipart: заголовок или поле формы `claimToken`), `/template-mismatch`, `/heartbeat`.
   Чужой или устаревший токен (задание выдали заново) → **409** «Задание взято другим исполнителем или уже закрыто».
   Токен действует, пока задание у этого потока исполнителя: в `PROCESSING`, `WAITING_TTN` и `TTN_RECEIVED`; храните его вместе с id задания.
3. **`POST /api/orders/:id/heartbeat`** - во время оформления раз в 1-2 минуты (`X-Claim-Token`). Ответ `{ ok, lockedUntil }`.
   Без heartbeat через `TASK_LOCK_TIMEOUT_MIN` задание уходит в `FAILED` (`failReason: NO_RESPONSE`) с тикетом
   «проверьте вручную, оформлен ли заказ» - **автоматически в очередь не возвращается** (иначе возможен второй заказ).
   Старое поведение (вернуть в очередь, если заказ точно не размещён) - только явно: `STALE_LOCK_REQUEUE=true`.
4. **Повтор отчёта безопасен**: тот же `/placement` (тот же `supplierOrderId`), `/ttn` (тот же номер), `/marketplace` после таймаута → `200` с текущим состоянием, без повторных записей в CRM и тикетов.
5. По API-ключу `/ttn` принимается только для `WAITING_TTN` (из `FAILED`/`PROCESSING` - только вручную из панели).
   ТТН раньше отчёта о размещении → **409** «Сначала отправьте результат размещения (POST /orders/:id/placement), затем ТТН».
   **Порядок вызовов:** `claim → heartbeat… → placement → ttn → marketplace`
   (heartbeat - всё время работы, в том числе пока ставите ТТН на маркетплейс; `ttn` - только если ждали ТТН от поставщика,
   `marketplace` - только если задание перешло в `TTN_RECEIVED`).
6. **Этап маркетплейса** (`TTN_RECEIVED`) тоже под присмотром: без отчёта и heartbeat дольше `TASK_LOCK_TIMEOUT_MIN`
   статус не меняется (заказ и ТТН уже есть), создаётся тикет HIGH «исполнитель не поставил ТТН на маркетплейс».
7. **Файлы**: `GET /api/files` (список) по API-ключу больше недоступен (403). `GET /api/files/:id` и `/:id/download` по ключу -
   только для файла ТТН задания в `PROCESSING`/`WAITING_TTN`/`TTN_RECEIVED` или файла, загруженного этим же ключом; иначе 404.
   Ссылку на ТТН исполнитель получает в самом задании.
8. **Несколько шаблонов у поставщика** (варианты оформления): план (`plan` в ответе claim и `GET /orders/:id/plan`) строится
   по шаблону, подходящему варианту отправки задания. В `plan.template` добавлено поле **`appliesTo`**
   (`ALWAYS` | `OWN_TTN` | `OWN_TTN_FILE` | `SUPPLIER_TTN`) - для логов.
   **Корзина и оформление (`CART`/`CHECKOUT`) с шагами по товарам** (количество, цена продажи) больше не повторяются целиком
   для каждого товара: страница одна (`perItem: false`), шаги по товарам идут в `steps` подряд по позициям с полями `itemId`, `itemIndex`,
   номер строки уже подставлен в `selector`. Исполнитель просто выполняет `steps` по порядку. Страница товара (`PRODUCT`) - как раньше, `perItem: true`.
   В `search.items[]` и `items[]` страниц товара добавлены `quantity` и `price` (цена продажи за 1 шт.), в `search.items[]` - ещё `total`.
9. **База товаров** (если включена, см. «База товаров и остатки нашего склада»): `claim` выдаёт задание только после проверки по базе;
   в плане `item.sku` - верный артикул из базы (по нему искать у поставщика), новый источник `item.crmSku` - артикул как в CRM,
   в `search.items[]` добавлены `crmSku` и `baseStatus`. Задания `AWAITING_DECISION` и `OWN_STOCK` исполнитель не получает. Менять скрипт исполнителя не нужно.
10. **BlackBox** (если включён, см. «Проверка покупателя в BlackBox»): `claim` выдаёт задание только после проверки покупателя;
   в `GET /api/orders/:id` для API-ключа появились поля `buyerRisk`, `decisionReasons` и др., `buyerReport` всегда `null`.
   В плане может быть предупреждение «Покупатель в чёрном списке BlackBox (оператор решил отправлять)». Менять скрипт исполнителя не нужно.
11. **Блоки шаблона, переменные, сверка корзины** (см. «Блоки шаблона»). Новое в плане и отчётах:
   - у шага новые поля **`screenshot`** (`NONE` | `BEFORE` | `AFTER` | `BOTH`) и **`steps`** (вложенные шаги у блоков);
   - новые действия: `COUNT`, `REPEAT`, `IF`, `FOR_EACH_ITEM`, `VERIFY_CART`; `READ` может сохранять значение в переменную (`options.var`);
   - в значениях могут остаться **`{{vars.имя}}`** - их подставляет исполнитель из своих переменных во время работы;
   - в плане новые поля верхнего уровня: `delivery {method, methodId, groups}`, `payment {...}`, `supplierPayment {mode, note}`, `cart [...]`;
   - **`item.sku` приходит без приставки поставщика** («Jam331 (OD)» → «Jam331»), если она задана в карточке поставщика;
   - `heartbeat` принимает **`step`** (текущий шаг, строка) и **`vars`** (переменные с `report: true`); `placement` тоже принимает `vars`;
   - новая причина ошибки **`CART_MISMATCH`** (корзина не совпала с заказом) в `placement.reason`.
   Старый исполнитель продолжит работать с шаблонами без блоков. Полная инструкция для исполнителя - `docs/RUNNER.md`.
12. **Скриншоты задания, баланс и списание у поставщика.**
   - `POST /api/files` (скриншот) принимает `orderId`, `step` (шаг «Страница → шаг»), `phase` (`BEFORE` | `AFTER` | `ERROR` | `OTHER`) и `X-Claim-Token`:
     файл привязывается к заданию (счётчик в списке заданий, галерея в карточке, ротация). Чужое задание - файл сохраняется без привязки;
   - `screenshotKey` из `placement` / `unavailable` / `marketplace` / `template-mismatch` тоже привязывается к заданию (`phase: ERROR`);
   - `placement` принимает `charged` (списано с баланса, число или строка с сайта) и `balance` (баланс после); `heartbeat` - `balance`.
     То же из переменных `charged` / `balance` (READ с `report: true`). В плане - `trackBalance` (включён ли учёт у поставщика);
   - `PUT /api/suppliers/:id/balance {balance}` - баланс кабинета вне задания (scope `orders:write`).
13. **Пауза и повторы шага** (миграция `20261220000000_step_retries`): у шага в плане `waitBeforeMs`, `attempts`, `retryDelayMs`,
   в `options.expect` - проверка успеха; у проверок `check` - `waitMs` (ждать, пока условие станет верным).
   Старые шаблоны: `attempts: 1`, без пауз - поведение прежнее. Как выполнять - `docs/RUNNER.md`, раздел 7.2a.
   У блоков (`REPEAT`, `IF`, `FOR_EACH_ITEM`) `waitBeforeMs` / `waitAfterMs` - пауза один раз до и после всего блока (`docs/RUNNER.md`, раздел 8).
14. **Ожидание всплывающих окон** (миграция `20261220100000_popup_appear_wait`): у окна в `plan.popups` поле **`appearTimeoutMs`**
   (0-60000 мс, по умолчанию 0) - сколько ждать появления окна после открытия страницы. 0 - только проверить, видно ли окно сейчас (как раньше).
   Ждать окна страницы одновременно, опрос каждые 200-500 мс; не появилось - не ошибка. Подробно - `docs/RUNNER.md`, раздел 7.5.
15. **Подстановка в `options`**: сервис подставляет значения заказа (`{{delivery.city}}`, `{{order.crmId}}`…) не только в `selector` и `value`,
   но и во все строки `options` шага: селекторы `expect` и `check`, селекторы сверки корзины, `times` у `REPEAT`. Раньше там оставался текст `{{…}}`.
   `{{vars.*}}` по-прежнему подставляет исполнитель. Неизвестная переменная в `options` теперь не даёт сохранить шаблон.
16. **Проверки у поставщика** (миграция `20261222000000_supplier_automation`): новые эндпоинты `POST /api/checks/claim` и
   `POST /api/checks/:id/result` - проверка статуса заказа и поиск ТТН поставщика по шаблонам мониторинга (вид шаблона `STATUS` / `TTN`).
   Проверка не задание: свой токен `checkToken`, статус задания не меняется, heartbeat не нужен. Старый скрипт продолжает работать -
   просто не берёт проверки. Как выполнять - `docs/RUNNER.md`, раздел 10a.
   В плане новые поля `kind` (`ORDER` / `STATUS` / `TTN`), `supplierOrderId`, `commentVariant`; источник значения `order.supplierOrderId`.
   `POST /orders/claim` не выдаёт задания поставщика на паузе (после N ошибок подряд или вручную).
17. **Цены товара со скидкой** (миграция `20261222100000_item_discount`): `item.price` и `item.total` в плане - уже со скидкой
   из заявки CRM (`products[].discount`, `percentDiscount`): `item.total` = «Сумма со скидкой» SalesDrive, `item.price` = она / количество.
   Скидка суммой - на всю позицию, процентом - от суммы позиции, отрицательная - наценка. Новые источники `item.basePrice` (без скидки)
   и `item.discount`; в `plan.search.items[]` - поле `discount`. Скрипту исполнителя менять ничего не нужно - он получает готовые значения.
   Заявки, синхронизированные до обновления, получат скидку при следующем изменении в CRM (до этого - цены без скидки).
   Для денежных источников в `options` шага: `round` (`up` / `down` / `nearest` - до целой гривны) и `trimZeros: true` (без «.00»).
18a. **Мониторинг через API поставщика** (миграция `20261223000000_supplier_api`): у поставщика с включённым «Проверять статус
   и ТТН через API» `POST /api/checks/claim` проверки не выдаёт - их делает сервис. Скрипт исполнителя менять не нужно.
18b. **Защита от ошибочного оформления и ложной ТТН** (миграция `20261224800000_placement_uncertain`, по аудиту):
   - **Формат ТТН** проверяется до записи из любого канала (`/ttn`, проверки «Ожидание ТТН», API поставщика, панель, решение
     «со своего склада»): латиница и цифры, 8-30 символов, не меньше 8 цифр; пробелы и дефисы убираются («20 4500 0000 1234» →
     «20450000001234»). Текст («Не готова», «Очікує») по `/ttn` и `PATCH` → **400**; от мониторинга - игнорируется, задание ждёт дальше.
   - **Heartbeat в `WAITING_TTN`**: если исполнитель после `placement` сам ждёт ТТН, его heartbeat (тот же `claimToken`) теперь
     принимается: `{ ok: true, lockedUntil: null, taskStatus: "WAITING_TTN" }`. Срок ожидания ТТН он не продлевает. Раньше был 409.
     Чужой или старый токен - по-прежнему 409.
   - **`placement` с `submitted: true`** (необязательно): «кнопку оформления нажал, а результат неясен» (нет страницы успеха,
     обрыв). Задание - `FAILED` с `placementUncertain: true`, без автоповтора даже при `retryable: true`. То же ставит watchdog,
     когда исполнитель пропал посреди работы (`NO_RESPONSE`). Вернуть такое задание в очередь можно только после проверки
     кабинета: `POST /orders/:id/retry {"confirmNoOrder": true}` (панель: отметка «Я проверил кабинет поставщика: этого заказа там нет»;
     бот - отдельная кнопка). Без подтверждения - **409**.
   - **Устаревшая проверка**: ТТН от мониторинга записывается, только если это та же попытка оформления (`WAITING_TTN`, тот же
     `placedAt` и номер у поставщика). Ручное снятие / возврат закрывает выданную проверку - её отчёт получит 409.
   - **Один номер у поставщика в нескольких заявках** («12345678» и «№ 12345678»): при `placement` - тикет HIGH; мониторинг через API
     такой номер не применяет ни к одной заявке, пока номер не исправят.
   - **Шаблоны: точный выбор города и отделения** - новые источники `delivery.cityLabelMatch`, `delivery.branchNameMatch`,
     `delivery.cityMatch`: готовое условие XPath, вставляется в квадратные скобки без кавычек:
     `//div[contains(@class,'v-list-item-title')][{{delivery.cityLabelMatch}}]`. Апостроф учитывается целиком и любого вида
     (Кам'янське / Кам’янське / Камʼянське), пустое значение - `false()` (ничего не найдёт, а не первую строку списка).
     Старые `cityLabelPrefix` / `branchPrefix` работают, но у «Кам'янське» оставляют «Кам» - замените в своих шаблонах.
     Если город или отделение по коду из заявки не найдены в справочнике НП, в плане - предупреждение (`ok: false`).
   - **Справочник НП**: если загрузка оборвалась (НП заявила больше, чем отдала), старые записи не удаляются, в состоянии -
     предупреждение «Загрузка неполная…». Удалённые населённые пункты считаются отдельно (`lastCitiesRemoved`).
18g. **Шаг-остановка с причиной: `options.failReason`** у `WAIT_FOR` (шаги «ОШИБКА: …» на несуществующий `#autoorder-stop-order`):
   `OUT_OF_STOCK` / `NOT_FOUND` / `PRICE_CHANGED` - исполнитель сообщает `unavailable` по текущему товару (задание FAILED, позиция
   помечена, покупателю звонок), `OTHER` - `placement` с `reason: "OTHER"` и именем шага как причиной. Без `failReason` - как раньше
   (`template-mismatch`, «Изменился сайт поставщика»). Шаблоны Opt-Drop: проверка наличия на странице товара (плашка «Відсутній», класс `is-out`).
18f. **`FILL` с `options.autocomplete: false`** - исполнитель только вводит текст и **не выбирает** подсказку сам
   (раньше на «Город: ввести» он выбирал подсказку по названию и падал на тёзках: «неоднозначный выбор «Десна»»). Подсказку выбирает
   следующий шаг шаблона. `delivery.cityLabelMatch` теперь собирается по частям: название (дальше пробел или конец) + тип
   «(селище міського типу)» + область из справочника НП - так находится и строка тёзки вида
   «Десна (Вінницька обл.) (селище міського типу) Вінницька область». Шаблон Opt-Drop обновлён: `autocomplete: false` у
   «Город: ввести», «Улица: ввести», «Отделение: ввести …», «Укрпошта: город».
18e. **Пауза перед повтором и ручная остановка** (миграция `20261225100000_retry_delay`). Временная ошибка (`placement`
   с `retryable: true`) возвращает задание в очередь не сразу, а через `TASK_RETRY_DELAY_SEC` x номер попытки (по умолчанию 300 с,
   не больше часа; поле `retryAt`, причина в задании «Повтор после временной ошибки исполнителя - не раньше ЧЧ:ММ»). Раньше следующий
   `claim` выдавал его моментально. «Повторить сейчас» в панели (или `POST /orders/:id/retry`) снимает паузу. То же - для возврата
   зависшего задания по `STALE_LOCK_REQUEUE`. Новая причина `reason: "ABORTED"` - оператор остановил задание в исполнителе:
   `FAILED` без автоповтора (даже с `retryable: true`), тикет MEDIUM, авто-пауза поставщика её не считает.
18d. **Нет логина и пароля поставщика - задание ждёт.** Если активный шаблон оформления поставщика входит в кабинет по логину
   (шаг с `credentials.login` / `credentials.password` - в источнике, в значении `{{credentials.…}}` или в адресе страницы),
   а доступы не заданы, задания этого поставщика исполнителю **не выдаются** (остаются `NEW`, как у поставщика на паузе).
   Причина в задании: «Не заданы логин и пароль кабинета поставщика…»; тикет HIGH «Не заданы логин и пароль поставщика … - задания ждут»
   (раз в минуту, с числом ждущих заданий). Указали доступы (`PUT /api/suppliers/:id/credentials`) - задания уходят в работу сами,
   тикет закрывается. Шаблон без входа по логину (например, вход по сохранённым cookies) - не блокирует.
18c. **Комментарий для поставщика из CRM** (миграция `20261224900000_supplier_comment`): колонка заявки, ключ API в
   `SALESDRIVE_FIELD_SUPPLIER_COMMENT`. Заполнена - этот текст уходит поставщику в `supplier.comment` (и `plan.comment`)
   вместо варианта по кругу и комментария шаблона; очередь вариантов при этом не сдвигается. В плане - `commentSource`:
   `CRM` / `VARIANT` / `TEMPLATE`. Отдельный источник для шаблона - `{{order.supplierComment}}`. Скрипту исполнителя менять
   ничего не нужно, если он вводит `supplier.comment`. Хранится зашифрованным, в задании - `supplierComment`.
18. **Переходный период**: пока `CLAIM_TOKEN_REQUIRED=false` (по умолчанию), запросы без токена принимаются по старой логике (с предупреждением в логе `[orders] claimToken missing`).
   **После обновления скрипта исполнителя включите `CLAIM_TOKEN_REQUIRED=true`** - тогда без токена любая мутация задания по API-ключу отклоняется.

| Метод | Путь | Тело |
|---|---|---|
| POST | `/api/orders/claim` | `{supplierId?}` → задание + `claimToken` или **204**, если очередь пуста |
| POST | `/api/orders/:id/heartbeat` | `X-Claim-Token`, `{step?, vars?}` → `{ ok, lockedUntil }` (в `WAITING_TTN`: `lockedUntil: null`, `taskStatus`) |
| POST | `/api/orders/:id/placement` | `{success, supplierOrderId?, supplierId?, error?, retryable?, submitted?, reason?, screenshotUrl?, vars?}` |
| POST | `/api/orders/:id/ttn` | `{deliveryNumber, ttnFileUrl?, ttnFileKey?, carrier?}` - ТТН уйдёт и в заявку CRM |
| POST | `/api/orders/:id/marketplace` | `{success, error?, screenshotUrl?}` |
| GET | `/api/orders` | `?taskStatus=WAITING_TTN,TTN_RECEIVED&search=&supplierId=&page=&limit=` (search: ID заявки, ТТН, номер у поставщика, телефон целиком) |
| GET | `/api/orders/:id`, `/api/orders/crm/:crmId` | `?includeRaw=true` - с исходным JSON из CRM (расшифрованным) |
| GET | `/api/orders/stats` | количество по статусам |
| PATCH | `/api/orders/:id` | панель: `{supplierId, supplierAuto?, taskStatus: NEW|CANCELED, force?, deliveryNumber, ttnMode: OWN_TTN|SUPPLIER_TTN, ttnFileRequired, ttnFileUrl, skipTtnItemIds}` |
| POST | `/api/orders/:id/retry` | панель: `{force?, confirmNoOrder?}` - вернуть в очередь (`force` - только ADMIN; `confirmNoOrder` - проверили кабинет, заказа нет) |
| POST | `/api/orders/:id/decision` | панель: `{source: SUPPLIER\|OWN_STOCK, deliveryNumber?}` - задание ждёт решения (склад и/или BlackBox): откуда отправка |
| POST | `/api/orders/:id/stock-check` | панель: перепроверить товары по базе и остатки склада |
| POST | `/api/orders/:id/stock-check/skip` | панель: пропустить проверку (база недоступна) - задание сразу доступно исполнителю |
| POST | `/api/orders/:id/buyer-check` | панель: перепроверить покупателя в BlackBox (мимо кэша) |
| POST | `/api/orders/:id/buyer-check/skip` | панель: пропустить проверку BlackBox (BlackBox недоступен) |

Ручные переходы: в `NEW` - только из `FAILED`/`CANCELED`; в `CANCELED` - из `NEW`/`FAILED`/`WAITING_TTN`/`AWAITING_DECISION`/`OWN_STOCK`. Если у задания уже есть заказ у поставщика
(`supplierOrderId` или `placedAt`), повтор требует `force: true` (иначе 409 «Повтор создаст второй заказ»).
**`force` может передать только ADMIN** (OPERATOR → 403). Если неизвестно, оформлен ли заказ (`placementUncertain`), нужен
`confirmNoOrder: true` (любой пользователь, после проверки кабинета поставщика), иначе 409. В боте - экран подтверждения; кнопку «повторить (будет второй заказ)» видит только администратор.
Пока задание в работе у исполнителя (`PROCESSING`, `TTN_RECEIVED`), поставщика, ТТН, режим ТТН, ссылку на файл и `skipTtnItemIds` менять нельзя → 409.
Снятое вручную задание (`canceledBy: USER`) синхронизация обратно в очередь не вернёт; снятое из CRM (`CRM`) - вернёт, когда «Автозамовлення» поставят снова.
Поставщик, назначенный вручную (`supplierId: <число>` → `supplierManual: true`), синхронизация не меняет; в боте рядом с ним «(вручную)».
`supplierId: null` (отвязать) или `supplierAuto: true` возвращают выбор поставщика синхронизации (`supplierManual: false`) - его пересчитает следующее изменение заявки в CRM. Смена ТТН из панели уходит в CRM и перекачивает PDF.

`includeRaw=true` (исходный JSON CRM с ПДн): для API-ключа нужен scope `orders:raw` (не входит в набор исполнителя), для пользователя - роль ADMIN.
`GET /api/orders/:id/ttn-file`: редирект только на файл в S3; внешнюю ссылку отдаёт как `{ url }`.

- `claim` атомарный (`FOR UPDATE SKIP LOCKED`) - несколько потоков исполнителя не получат одно задание.
- Отчитаться по заданию может только тот ключ, который его взял.
- Watchdog раз в минуту: задание в `PROCESSING` без heartbeat дольше 15 мин → `FAILED` + тикет (в очередь - только при `STALE_LOCK_REQUEUE=true`);
  `TTN_RECEIVED` дольше 15 мин → тикет (статус прежний); `WAITING_TTN` дольше 30 мин → `FAILED` + тикет.
- Ошибки размещения/маркетплейса создают тикет с привязкой к заданию и скриншотом.

## База товаров и остатки нашего склада

Необязательно: включается переменными `PRODUCT_LOOKUP_URL` и `PRODUCT_LOOKUP_TOKEN` (плагин OpenCart «Product Lookup API», см. `.env.example`).
Без них всё работает как раньше.

**Зачем.** В CRM в артикуле товара иногда записана модель - по ней у поставщика товар не найти. И часть товаров есть на нашем складе:
такой заказ, возможно, выгоднее отправить самим.

**Как работает.**

1. Новое задание (`NEW`) не выдаётся исполнителю, пока не проверено (`stockCheckedAt` пуст; в панели - «Проверяем товары по базе…»).
2. Фоновая проверка (каждые `PRODUCT_LOOKUP_INTERVAL_SEC`, и сразу после синхронизации с CRM) ищет товары пачкой
   (`POST` JSON `{by, q: [...]}`, токен - заголовком `X-Api-Token`) по артикулу из CRM, точное совпадение.
   `PRODUCT_LOOKUP_BY=auto` (по умолчанию) - в два шага: сначала только по артикулу (`by=sku`), а не найденное - повторно по модели
   (`by=model`). Так в CRM в артикуле может быть модель, и товар, у которого эта модель записана в артикуле другого товара, не путается с ним.
   По каждой позиции сохраняется `baseStatus`:
   - `FOUND` - найден: `baseSku` (верный артикул), `baseModel`, `baseName`, `ownStockQty`. **По `baseSku` исполнитель ищет товар у поставщика**
     (`item.sku` в плане; артикул как в CRM - `item.crmSku`);
   - `AMBIGUOUS` - нашлось несколько товаров (например, артикул совпал у одного и модель у другого): артикул не меняется, кандидаты в `baseCandidates`;
     приоритет при выборе - точное совпадение артикула, затем единственный активный товар;
   - `NOT_FOUND` - не найден (или артикула нет / в нём запятая - плагин режет список по запятым): ищем у поставщика по артикулу из CRM.
3. **Остаток на нашем складе** (поле `PRODUCT_LOOKUP_STOCK_FIELD`, по умолчанию `own_stock_qty`) больше нуля хоть у одной позиции
   (`PRODUCT_LOOKUP_STOCK_RULE=enough` - остатка хватает на количество) → задание переходит в **`AWAITING_DECISION`** и создаётся тикет
   «Товар есть на нашем складе - решите, откуда отправка» (в Telegram - с кнопками решения).
4. Решение - `POST /api/orders/:id/decision` (панель или бот):
   - `{"source":"SUPPLIER"}` → `NEW`, задание уходит исполнителю как обычно (`fulfillment: SUPPLIER`);
   - `{"source":"OWN_STOCK","deliveryNumber":"2045…"}` → **`OWN_STOCK`**: исполнитель задание не получает, ТТН (можно сразу или позже через `PATCH /orders/:id`)
     записывается в заявку CRM. Если у поставщика уже есть заказ - 409. Передумали - `source: SUPPLIER` вернёт в очередь.
   Тикет закрывается автоматически.
5. База недоступна - задания ждут: повтор через 30 с → 1 → 2 → 5 → 10 → 15 мин; после `PRODUCT_LOOKUP_ALERT_AFTER` неудач подряд
   (или сразу при неверном токене) - тикет «База товаров недоступна» (закроется сам, когда база заработает).
   Срочный заказ: «Пропустить проверку» (`POST /api/orders/:id/stock-check/skip`).
6. Состав заявки в CRM изменился (товар, вариант, количество) - проверка повторяется; ждавшее решения задание возвращается на проверку.
   Снятое и возвращённое в очередь задание тоже проверяется заново (если оператор ещё не выбрал «от поставщика»).
7. Отказ покупателя по заданию `AWAITING_DECISION` снимается автоматически, как `NEW`; по `OWN_STOCK` - тикет «не отгружайте посылку».

**Наличие у поставщика** (поле `PRODUCT_LOOKUP_SUPPLIER_FIELD`, по умолчанию стандартное `quantity` товара) сохраняется в позиции
(`supplierStockQty`) и показывается оператору: в пробном поиске, в карточке задания, в блоке решения и в боте; в плане для исполнителя -
`search.items[].supplierStock` и предупреждение, если по базе у поставщика 0. **На решение оно не влияет:** задание ждёт оператора,
только если товар есть на нашем складе; если на нашем складе 0 - задание уходит исполнителю (на сайте поставщика наличие исполнитель проверяет сам).

### Поставщик - из базы товаров

**Поставщик задания берётся только из базы товаров** (поле товара `PRODUCT_LOOKUP_SUPPLIER_ID_FIELD`,
по умолчанию `supplier_id`), поле CRM «Постачальник» не используется.

- Сопоставление: в карточке поставщика поле **«ID в базе товаров»** (`lookupSupplierId`, уникальное) = `supplier_id` его товаров.
  Найденный по позиции поставщик базы сохраняется в `items[].baseSupplierId`.
- Все товары заявки у одного поставщика → он назначается заданию (режим ТТН - его). Назначенного вручную (`supplierManual`) проверка не меняет.
- **Товары у разных поставщиков** → задание `AWAITING_DECISION` с причиной `SUPPLIER_CHOICE`, поставщик снят, тикет
  «Товары у разных поставщиков - выберите поставщика». В карточке (`GET /orders/:id`) - `supplierCandidates: [{supplierId, name, items}]`.
  Решение: отдать всю заявку одному поставщику - `PATCH /api/orders/:id {"supplierId": 7}` (панель: кнопка «Выбрать» у кандидата
  или «Другой поставщик»; бот: кнопка поставщика в карточке) → задание в очередь, тикет закрывается. Либо снять задание.
  Если задание ждёт ещё и решения по складу / BlackBox, оно остаётся `AWAITING_DECISION`, пока не решены все причины.
- Товара нет в базе, у товара не указан поставщик или его `supplier_id` не сопоставлен → поставщик не назначается
  (исполнитель задание не получает), тикет «Не удалось определить поставщика»; для несопоставленного ID - тикет
  «Поставщик из базы товаров не сопоставлен: ID N». Указали «ID в базе товаров» у поставщика - такие задания проверяются по базе заново сами.
  Можно и назначить поставщика вручную.
- `AMBIGUOUS` (несколько товаров в базе): поставщик берётся, если у всех кандидатов он один.
- «Автоматически» в окне поставщика задания (`{"supplierAuto": true}`) - снять ручной выбор и проверить задание по базе заново.

Без базы товаров поставщик автоматически не назначается - только вручную (поле CRM «Постачальник» не используется).

Колонка «Статус автозамовлення» в CRM: `AWAITING_DECISION` → «Є на власному складі - очікує рішення», `OWN_STOCK` → «Відправка з власного складу»,
`SUPPLIER_CHOICE` → «Різні постачальники - очікує рішення» (задание ждёт только выбора поставщика; без своей опции в списке CRM пишется опция «очікує рішення»).

| Метод | Путь | Описание |
|---|---|---|
| GET | `/api/product-lookup/status` | включено ли, ждут проверки / решения, последняя ошибка |
| POST | `/api/product-lookup/test` | `{q: ["SH-1", …]}` - как сервис видит эти артикулы (статус, верный артикул, остаток) |
| POST | `/api/product-lookup/run` | ADMIN: проверить ожидающие задания сейчас |

## Аналитика и обзвон покупателей

Раздел панели **«Аналитика»**: период - день, неделя (с понедельника), месяц или свой диапазон; фильтр по поставщику.
Дни считаются в часовом поясе браузера оператора.

- **Сводка:** сколько заказов пришло из CRM и на какую сумму, сколько оформлено (у поставщика и со своего склада),
  сколько не оформлено из-за отсутствия товара (и на какую сумму), другая цена, ошибки, очередь, ждут ТТН, отмены и отказы,
  среднее время оформления; график по дням (есть вид таблицей); разбивка по поставщикам; каких товаров чаще всего нет.
- **Воронка:** поступило из CRM -> оформлено (у поставщика / со склада) -> отправлено (есть ТТН; «в пути» - исход ещё неизвестен)
  -> забрано покупателем; отдельно возвраты, процент выкупа (забрано из получивших исход) и отказы.
  «Забрано» и «возврат» сервис узнаёт по статусу заявки в CRM: в справочнике «Статусы CRM» (Настройки) отметьте статусы
  ролями **«Покупатель забрал»** (`DELIVERED`) и **«Возврат»** (`RETURNED`) с их ID в SalesDrive. Дальше фоновый опрос
  раз в 30 минут (настройка `outcomeTracking`: `enabled`, `intervalSec` от 600, `windowDays` для первого запуска) спрашивает
  SalesDrive только заявки в этих статусах, изменённые с прошлого раза, и записывает исход (`outcome`, `outcomeAt`, `status`).
  Если заявка ещё приходит при синхронизации, исход записывается и оттуда. На выдачу заданий исполнителю исход не влияет.
- **Часовой пояс:** дни считаются в поясе браузера. Если Postgres не знает присланное имя (новые версии не знают `Europe/Kiev`,
  старые - `Europe/Kyiv`), берётся второе написание, а если не подходит ни одно - сдвиг от UTC.
- **Обзвон:** заказы, по которым нужно связаться с покупателем. Сервис помечает их сам:
  - `OUT_OF_STOCK` - исполнитель сообщил, что товара нет у поставщика (`/unavailable` или `/result` с `reason: OUT_OF_STOCK`);
  - `PRICE_CHANGED` - у поставщика другая цена;
  - `NO_STOCK` - по базе товаров нет ни на нашем складе, ни у поставщика. Задание **всё равно уходит исполнителю**, как и раньше
    (база может отставать от сайта поставщика); если исполнитель оформил заказ, пометка закрывается сама.
    Если товар есть на нашем складе, задание, как и раньше, ждёт решения оператора, даже когда у поставщика его уже нет.
  - `MANUAL` - любой заказ можно добавить в обзвон вручную (меню задания «Добавить в обзвон»).

  Статусы звонка: «Позвонить», «Не дозвонились», «Подождёт», «Сообщили», «Отказался», «Закрыто». Статус и заметка
  меняются прямо в таблице или в карточке задания; по умолчанию список показывает тех, кому ещё нужно позвонить.
  Список выгружается в CSV (открывается в Excel). Телефоны и ФИО - только пользователям панели.

| Метод | Путь | Описание |
|---|---|---|
| GET | `/api/analytics/summary` | `from`, `to` (ISO), `tz`, `supplierId` - сводка, по дням, по поставщикам, чего нет, обзвон |
| GET | `/api/analytics/calls` | список обзвона: `callStatus` (через запятую), `reason`, `q` (номер CRM), `supplierId`, `from`/`to` (иначе все пометки), `page`, `limit` |
| GET | `/api/analytics/calls.csv` | то же в CSV (`;`, UTF-8 с BOM) |
| PATCH | `/api/orders/:id/call` | `{callStatus, callNote?}`; `callStatus: null` - убрать из обзвона |

## Проверка покупателя в BlackBox

Необязательно: нужен ключ `BLACKBOX_API_KEY` (из кабинета [blackbox.net.ua](https://blackbox.net.ua), в env).
Без него всё работает как раньше. Всё остальное - в панели: **«Настройки → Проверка покупателя (BlackBox)»** (группа настроек `blackbox`),
меняется на лету, без перезапуска:

| Настройка | Значения | По умолчанию |
|---|---|---|
| `enabled` | проверять покупателей; `false` - задания уходят исполнителю без проверки | `true` |
| `recheck` | `EVERY_ORDER` - каждый заказ из CRM новым запросом; `PERIOD` - по телефону раз в `periodHours` | `PERIOD` (`BLACKBOX_CACHE_HOURS=0` → `EVERY_ORDER`) |
| `periodHours` | 1-2160 ч | `BLACKBOX_CACHE_HOURS` (24) |
| `scope` | `ALL` - всех; `COD` - только с наложенным платежом | из `BLACKBOX_CHECK` |
| `holdMinTracks` | порог: невыкупов не меньше (1 - любой) | `BLACKBOX_MIN_TRACKS` (1) |
| `holdMinLoss` | или убытков продавцов не меньше, грн (0 - не учитывать) | 0 |
| `lookbackMonths` | невыкупы только за последние N месяцев (0 - все) | 0 |
| `action` | `HOLD` - ждёт решения оператора; `FLAG` - только пометка и тикет | из `BLACKBOX_ACTION` |

Env-переменные `BLACKBOX_ACTION`, `BLACKBOX_MIN_TRACKS`, `BLACKBOX_CHECK`, `BLACKBOX_CACHE_HOURS` - только значения по умолчанию до первого сохранения в панели.

**Зачем.** BlackBox - общая база покупателей, которые не забрали посылку с наложенным платежом (продавец заплатил за доставку и возврат).
Перед тем как оформлять заказ у поставщика, сервис проверяет телефон покупателя по этой базе.

**Как работает.**

1. Новое задание не выдаётся исполнителю, пока покупатель не проверен (`buyerCheckedAt` пуст; в панели - «Проверяем покупателя в BlackBox»).
   Проверка идёт фоном каждые `BLACKBOX_INTERVAL_SEC` и сразу после синхронизации с CRM - параллельно с проверкой по базе товаров.
2. Проверяются телефон получателя и телефон покупателя (если отличается) - API v1:
   `GET {BLACKBOX_URL}?data={"id":…,"params":{"phonenumber":"0XXXXXXXXX","api_key":"…"}}`.
   Номер приводится к виду `0XXXXXXXXX`; не украинский номер не проверяется.
3. `recheck=PERIOD`: ответ по телефону хранится `periodHours` (таблица `buyer_checks`: слепой индекс телефона, отчёт зашифрован) -
   повторные заказы того же покупателя не тратят лимит запросов. `EVERY_ORDER`: каждый заказ - свежий запрос.
4. Считаются невыкупы (только за последние `lookbackMonths` месяцев; запись без даты учитывается всегда) и сумма убытков. Результат - `buyerRisk`:
   - `CLEAN` - в базе нет, задание идёт дальше;
   - `NOTICE` - есть записи, но порог не достигнут: пометка в задании, без тикета и без задержки;
   - `FLAGGED` - порог достигнут (невыкупов ≥ `holdMinTracks` **или** убытков ≥ `holdMinLoss`): тикет «Покупатель в чёрном списке BlackBox»
     (в тексте тикета нет ФИО и телефона). При `action=HOLD` задание переходит в **`AWAITING_DECISION`** с причиной `BUYER_RISK`
     и не обрабатывается до решения оператора; при `FLAG` - только пометка и тикет, задание уходит исполнителю;
   - `SKIPPED` - нет телефона, BlackBox не принял номер, заказ без наложенного платежа (`scope=COD`) или пропущено вручную.
   Порог на момент проверки сохраняется в отчёте (`buyerReport.rule`). Новые настройки действуют на следующие проверки;
   уже проверенное задание можно перепроверить («Перепроверить покупателя в BlackBox»).
5. Решение оператора - тот же `POST /api/orders/:id/decision` (панель, бот, кнопки в уведомлении):
   `SUPPLIER` - «всё равно отправить» (уйдёт исполнителю), `OWN_STOCK` - со своего склада, или снять задание (`PATCH`, `taskStatus: CANCELED`).
6. Отчёт (ФИО из базы, даты, отделения, убытки, комментарии продавцов) - поле `buyerReport` в `GET /api/orders/:id` **только для пользователей панели**;
   в списке заданий и для API-ключей (исполнитель) - `null`.
7. BlackBox недоступен - задания ждут с паузами (30 с → … → 15 мин); после `BLACKBOX_ALERT_AFTER` неудач подряд, а при неверном ключе (102)
   или закончившихся запросах (104) - сразу тикет «BlackBox недоступен». Срочный заказ - «Пропустить проверку BlackBox».
   Осталось меньше `BLACKBOX_LOW_QUERIES` запросов - тикет «BlackBox: осталось N запросов».
8. В CRM изменили телефон получателя - покупатель проверяется заново. Задание, снятое из CRM и возвращённое, проверяется заново.

**Причины ожидания решения.** `AWAITING_DECISION` теперь может означать склад, BlackBox или оба сразу - поле `decisionReasons`
(`OWN_STOCK`, `BUYER_RISK`). Перепроверка склада снимает только причину «склад»: если покупатель в чёрном списке, задание продолжает ждать.
Решение оператора снимает все причины. Если оператор уже выбрал «от поставщика», проверка склада больше не задерживает задание.

Колонка «Статус автозамовлення» в CRM: новый код `BUYER_RISK` → «Покупець у чорному списку - очікує рішення».
Если для него не задана опция списка, а для `AWAITING_DECISION` задана - пишется опция `AWAITING_DECISION`.

| Метод | Путь | Описание |
|---|---|---|
| GET | `/api/blackbox/status` | `configured` (ключ задан), `enabled` (и включено в настройках), `settings`, ждут проверки / решения, остаток запросов, последняя ошибка |
| POST | `/api/blackbox/test` | ADMIN: `{phone, useCache?}` - проверить номер (тратит запрос, если номера нет в кэше); `risk` - что было бы с заказом по текущему порогу. Работает и при выключенной проверке |
| POST | `/api/blackbox/run` | ADMIN: проверить ожидающие задания сейчас |

**Отзыв о покупателе в BlackBox (API v2).** В задании: меню «Отзыв о покупателе в BlackBox»; если покупатель не забрал заказ
(исход `RETURNED` или отказ) - в карточке появляется подсказка с кнопкой. Форма заполняется из заказа: телефон получателя, ТТН,
фамилия и имя (из ФИО получателя), служба доставки (BlackBox принимает только Нову пошту - `type_track=1` и Delivery - `4`),
город, дата отправки; оператор дописывает убытки и комментарий (есть готовые варианты по-украински) и подтверждает.
Запрос: `POST {BLACKBOX_URL_V2}` формой `id, api_key, method=add, phonenumber, ttn, last_name, first_name, type_track, comment, city, date, cost`.
Ошибки BlackBox 151-154 показываются по-русски (152 - накладная уже в их базе - 409). Отправленное сохраняется в `blackbox_reports`
(ПДн зашифрованы): видно в задании и на странице «BlackBox» в меню панели (там же «Добавить отзыв» без заказа); одну ТТН второй раз
не отправляем (409). После отзыва кэш проверки по этому телефону сбрасывается. Удалить отзыв из BlackBox можно только через их поддержку.

| Метод | Путь | Описание |
|---|---|---|
| GET | `/api/blackbox/reports/draft/:orderId` | черновик отзыва из заказа + уже отправленные по нему |
| POST | `/api/blackbox/reports` | `{orderId?, phone, ttn, lastName, firstName?, typeTrack: 1\|4, comment?, city?, date? (ДД.ММ.ГГГГ), cost?}` → 201 |
| GET | `/api/blackbox/reports` | `?orderId=&limit=` - отправленные отзывы |

Формат ответа BlackBox с найденным покупателем (`data.phone_formatted`, `data.fios[]`, `data.tracks[]`) в официальной документации не описан -
он взят из открытого модуля zBlackBox для OpenCart; разбор терпимый (`TODO(review)` - сверить с реальным ответом по своему ключу).

## Поставщики: откуда поставщик задания

Поставщик задания берётся **только из базы товаров**: поле товара `supplier_id` (`PRODUCT_LOOKUP_SUPPLIER_ID_FIELD`)
сопоставляется с поставщиком по полю «ID в базе товаров» (`lookupSupplierId`) - см. «Поставщик - из базы товаров».
Поле SalesDrive «Постачальник» сервис **не читает** (переменной `SALESDRIVE_FIELD_SUPPLIER` больше нет), тикета «Поставщик из CRM не
сопоставлен» больше нет. Справочник поставщиков заводите сами: `POST /api/suppliers {"name": "Фортуна", "code": "MLF", "lookupSupplierId": 1}`
(или в панели).

Без подключённой базы товаров задания приходят без поставщика («Не назначен поставщик») - назначьте вручную:
`PATCH /api/orders/:id {supplierId}` (панель, бот). Задание без поставщика исполнителю не выдаётся.
Поля поставщика `crmId` / `crmLabel` больше не принимаются (колонки в БД остались от прежних версий, не используются).


### Режим отправки (ТТН)

У каждого поставщика - режим, как отправляется заказ:

| | ТТН создаёт поставщик `SUPPLIER_TTN` | По нашей ТТН, только номер `OWN_TTN` | По нашей ТТН, номер + PDF `OWN_TTN` + `ttnFileRequired` |
|---|---|---|---|
| Кто создаёт ТТН | поставщик | вы, в SalesDrive | вы, в SalesDrive |
| При оформлении вводим | адрес получателя | номер ТТН | номер ТТН + загружаем PDF |
| PDF ТТН | не качается | не качается | качается из SalesDrive в S3 **до** выдачи исполнителю |
| Исполнитель получает задание | сразу | когда в заявке CRM есть ТТН | когда есть ТТН и PDF уже в S3 |
| После размещения | `WAITING_TTN` - ждём ТТН поставщика 30 мин | сразу `COMPLETED` / `TTN_RECEIVED` (Авто ТТН) | так же |

```http
PATCH /api/suppliers/:id
{"ttnMode": "OWN_TTN", "ttnFileRequired": true}      # по нашей ТТН, нужен файл
{"ttnMode": "OWN_TTN", "ttnFileRequired": false}     # по нашей ТТН, только номер
{"ttnMode": "SUPPLIER_TTN"}                          # ждём ТТН от поставщика
{"ttnMode": "BOTH", "ttnFileRequired": false}        # оба варианта; по нашей ТТН - только номер
{"ttnMode": "BOTH", "ttnFileRequired": true}         # оба варианта; по нашей ТТН - номер + PDF
```

**Оба варианта (`BOTH`)** - поставщик принимает и нашу ТТН, и свою. Вариант для каждой заявки выбирается по тому, что пришло в задании:
есть ТТН в заявке CRM - задание идёт как `OWN_TTN` (номер или номер + PDF по `ttnFileRequired` поставщика, PDF скачивается автоматически)
и оформляется шаблоном «По нашей ТТН» / «По нашей ТТН + PDF»; ТТН нет - как `SUPPLIER_TTN`, шаблоном «ТТН поставщика».
ТТН появилась в заявке (или её вписали / стёрли в панели), пока задание в очереди (`NEW`), - режим пересчитается; задание в работе не меняется.
Важно: задание без ТТН сразу уходит исполнителю как `SUPPLIER_TTN`. Если отправляете по своей ТТН - создайте её до того, как отметить «Автозамовлення».
Чекбокс `supplierTTN` («ТТН постачальника») на вариант больше не влияет. У поставщиков с одним вариантом режим всегда их.
В шаблоне такого поставщика выбор варианта на сайте описывается шагами с условиями `OWN_TTN` / `OWN_TTN_FILE` и `SUPPLIER_TTN`
(напр. радиокнопка «Своя ТТН» и «Доставка поставщиком»); предупреждения шаблона проверяют оба варианта.

По умолчанию у всех `SUPPLIER_TTN`. Режим копируется в задание при назначении поставщика; изменение режима у поставщика применяется к его заданиям в очереди (`NEW`).
Для отдельного задания режим можно поменять: `PATCH /api/orders/:id {"ttnMode": "...", "ttnFileRequired": ...}`.
В Telegram-боте режим переключается кнопкой у поставщика: 🚚 → 🏷 → 📄 → 🔀 → 🔀📄.

Если отправка по нашей ТТН, а ТТН в CRM нет дольше `TTN_TIMEOUT_MIN` - тикет «Нет ТТН в заявке CRM». Как только ТТН появится, опрос её подхватит (и скачает PDF, если нужен).

В каждом задании поле `blockedReason` объясняет, почему оно ещё не выдано исполнителю: «Не назначен поставщик», «Отправка по нашей ТТН, а в заявке CRM нет ТТН», «Ждём PDF ТТН из SalesDrive».

## Шаблоны поставщиков (конструктор форм)

Шаблон описывает, как исполнитель заполняет сайт поставщика: **страницы** (вход, товар, корзина, **оформление заказа**, успех, ТТН) и **шаги** на них - селектор + действие + откуда взять значение + условие.

**Условие** у страницы или шага - от режима ТТН задания:

| condition | когда выполняется |
|---|---|
| `ALWAYS` | всегда |
| `OWN_TTN` | отправка по нашей ТТН (номер) - напр. поле «Номер ТТН», галочка «своя ТТН» |
| `OWN_TTN_FILE` | по нашей ТТН и поставщику нужен PDF - шаг `UPLOAD` с `ttn.fileUrl` |
| `SUPPLIER_TTN` | ТТН создаёт поставщик - поля ФИО, город, отделение; страница `TTN` для чтения ТТН |

Так одна страница «Оформление заказа» покрывает оба варианта. Полный пример - `docs/supplier-template.example.json`.

**Несколько шаблонов на поставщика.** Если варианты оформления на сайте сильно отличаются (например, «по нашей ТТН» -
вписываем номер; «без ТТН» - вводим адрес получателя, а потом ждём ТТН поставщика), удобнее вести их отдельными шаблонами.
У шаблона есть поле `appliesTo`, у каждого варианта - своя история версий и своя активная версия:

| appliesTo | для каких заданий |
|---|---|
| `ALWAYS` | универсальный - запасной для всех вариантов (так работали все шаблоны раньше) |
| `OWN_TTN` | отправка по нашей ТТН (в том числе с PDF, если нет отдельного `OWN_TTN_FILE`) |
| `OWN_TTN_FILE` | по нашей ТТН, поставщику нужен PDF |
| `SUPPLIER_TTN` | ТТН создаёт поставщик |

Для задания берётся самый точный активный шаблон: `OWN_TTN_FILE → OWN_TTN → ALWAYS` или `SUPPLIER_TTN → ALWAYS`.
Условия `condition` у страниц и шагов работают и внутри отдельных шаблонов.
`GET /api/suppliers/:id/template/variants` показывает, какой шаблон получит исполнитель в каждом варианте отправки поставщика и чего не хватает;
то же видно в чек-листе настройки. Отключить вариант (задания пойдут по универсальному) - `DELETE /api/suppliers/:id/template/variants/:appliesTo`.

Действия: `FILL`, `SELECT` (с `options.map` для сопоставления значений), `CLICK`, `UPLOAD`, `CHECK`, `WAIT_FOR`, `READ` (прочитать номер заказа `supplierOrderId` / ТТН поставщика `ttnNumber`).
Источники значений: `recipient.*` (ФИО раздельно, телефон в формате `options.format`: `international` / `plus` / `local`), `delivery.*`, `ttn.number`, `ttn.fileUrl`, `order.*` (в т.ч. `codAmount` - наложенный платёж), `supplier.comment` (по `commentTemplate`), `item.*` (страница повторяется для каждого товара), `credentials.login/password`.
В `value` и `urlPattern` можно писать шаблоны: `Заказ {{order.crmId}}`.

**Поиск товара** - поля шаблона:

| Поле | Пример | Зачем |
|---|---|---|
| `searchStartUrl` | `https://site/catalog` | стартовая страница, с которой исполнитель начинает поиск |
| `searchUrlTemplate` | `https://site/search?q={{search.query}}` | если сайт ищет по ссылке - готовая ссылка на результаты |
| `searchQueryTemplate` | `{{item.sku}}` (по умолчанию; нет артикула - название), `{{item.name}} {{item.variant}}` | что вводить в поиск |

В шагах доступны `search.query` и `search.url`; страница `SEARCH` повторяется для каждого товара.

**Всплывающие окна** (`popups` в шаблоне) - баннеры акций, cookies, подписка и т.п.:

| Поле | Пример | Зачем |
|---|---|---|
| `name` | `Баннер акции` | для людей и тикетов |
| `selectorType` | `CSS` / `XPATH` | тип обоих селекторов |
| `selector` | `div.promo-modal` | само окно - по нему исполнитель понимает, что окно открыто |
| `closeSelector` | `div.promo-modal .close` | кнопка «×» / «Не сейчас» |
| `closeKey` | `Escape` | клавиша, если кнопки нет (нужно `closeSelector` или `closeKey`) |
| `pageTypes` | `["CART","CHECKOUT"]` | где появляется; пусто - на любой странице |
| `appearTimeoutMs` | `3000` | сколько ждать появления окна после открытия страницы (по умолчанию 0 - только проверить, видно ли сейчас) |
| `waitAfterMs` | `300` | пауза после закрытия |

Алгоритм для исполнителя: после открытия каждой страницы - ждать окна этой страницы до их `appearTimeoutMs` (одновременно, опрос каждые 200-500 мс),
появившееся - закрыть, подождать `waitAfterMs`; не появилось - продолжать. **Перед повтором шага, который не удалось выполнить** (элемент не найден / клик перехвачен) -
проверить окна без ожидания; видимое - закрыть, подождать `waitAfterMs`, повторить шаг.
Окно не закрылось → `POST /api/orders/:id/template-mismatch` с `popupId` (тикет «Изменился сайт поставщика … окно «…»»).
Окно, которое появляется всегда в одном месте, можно описать и обычным шагом `CLICK` с `required: false`.

| Метод | Путь | Описание |
|---|---|---|
| GET | `/api/templates/meta` | справочники для конструктора: страницы, действия, условия, источники |
| GET | `/api/suppliers/:id/template` | активный шаблон + предупреждения под режим ТТН поставщика |
| PUT | `/api/suppliers/:id/template` | ADMIN: сохранить шаблон целиком → новая версия |
| GET | `/api/suppliers/:id/template/versions`, `/:templateId` | история версий |
| POST | `/api/suppliers/:id/template/versions/:templateId/activate` | откат на версию |
| DELETE | `/api/suppliers/:id/template/versions/:templateId` | ADMIN: удалить версию (активную нельзя - 409) |
| POST | `/api/suppliers/:id/template/versions/delete` | ADMIN: `{ids}` - удалить выбранные, активные пропускаются → `{deleted, skippedActive, notFound}` |
| POST | `/api/suppliers/:id/template/versions/cleanup` | ADMIN: `{keepLast, appliesTo?}` - оставить активную и N последних неактивных в каждом варианте |

При сохранении проверяются источники и `{{переменные}}` (ошибка 400), а в ответе - предупреждения: нет страницы оформления, при `OWN_TTN` нет поля номера ТТН, при PDF нет `UPLOAD`, при `SUPPLIER_TTN` нет полей адреса или чтения ТТН, нет чтения номера заказа и т.п.

### План для исполнителя

`GET /api/orders/:id/plan` (и поле `plan` в ответе `POST /api/orders/claim`) - шаблон, уже применённый к заданию: только страницы и шаги для его режима ТТН, со значениями (ФИО, телефон в нужном формате, город, номер ТТН, подписанная ссылка на PDF, комментарий, логин/пароль - только для ключа с `suppliers:credentials`). Страницы товаров развёрнуты по каждому товару.
`warnings` - чего не хватает (напр. пустое обязательное поле), `ok: true` - можно оформлять.
`search` - `startUrl` и для каждого товара `query` / `url`.
`popups` - всплывающие окна шаблона (см. выше): что проверять и как закрыть.

### Блоки шаблона

Шаг-блок содержит вложенные шаги в `steps` (до 4 уровней). Подробно с примерами - панель → Документация → «Шаблоны».

| Действие | Что делает исполнитель | Главное в `options` |
|---|---|---|
| `COUNT` | считает элементы по селектору, сохраняет в переменную | `var`, `report` |
| `READ` | читает текст (в `fieldKey` и/или переменную) | `var`, `report` |
| `REPEAT` | повторяет `steps` | `mode: TIMES\|WHILE\|UNTIL`, `times` (число или `{{vars.x}}`), `check`, `maxIterations` (20), `failOnLimit` (true) |
| `IF` | выполняет `steps` по условию | `when` (проверяет сервис: доставка, оплата, оплата поставщику), `check` (проверяет исполнитель на странице) |
| `FOR_EACH_ITEM` | выполняет `steps` для каждого товара в строке корзины этого товара | `match: SKU\|NAME\|INDEX`, `matchSelector` |
| `VERIFY_CART` | сверяет корзину с заказом, лишние товары - ошибка | `matchBy`, `skuSelector`, `nameSelector`, `qtySelector`, `checkQuantity` (false), `failOnExtra` (true) |

`check`: `{type: EXISTS|NOT_EXISTS|COUNT|VAR, selector?, var?, op: eq|ne|gt|gte|lt|lte|contains, value?, waitMs?}` (`waitMs` - ждать, пока условие станет верным).

**Пауза и повторы шага:** `waitBeforeMs` (пауза перед шагом), `attempts` (1-20 попыток), `retryDelayMs` (пауза между ними) и
`options.expect` - проверка успеха в формате `check`: клик «В корзину» засчитывается, только когда появился счётчик корзины.
Попытка не удалась (нет элемента за `timeoutMs`, действие упало, `expect` не выполнилась) → закрыть окна, подождать, повторить.
У блоков `waitBeforeMs` / `waitAfterMs` - пауза один раз до и после всего блока; `attempts` и `expect` у блоков нет.
`when`: `{delivery?: ["method:<ID CRM>" | "group:<ключ>"], payment?: [...], supplierPayment?: ["NONE"|"BALANCE"|"REQUISITES"], not?: bool}`.
Блок `IF` только с `when` сервис раскрывает сам: подошёл - его шаги встают на место блока, не подошёл - блок удаляется.
Группы способов доставки и оплаты - `PATCH /api/settings {"methodGroups": {"delivery": [{"key": "np", "name": "Нова пошта", "crmIds": [1, 9]}], "payment": []}}` (панель: Настройки → «Группы доставки и оплаты»).

Переменные: `COUNT`/`READ` с `options.var` сохраняют значение у исполнителя, дальше оно доступно как `{{vars.имя}}`.
С `report: true` исполнитель отправляет его в `heartbeat`/`placement` (`vars`), сервис хранит в задании (`basVars`, панель - блок «Исполнитель»).
`FOR_EACH_ITEM` в плане приходит с готовым списком `items[]` (по товару: `itemId`, `sku`, `name`, `quantity`, `price`, свои `steps` со значениями).
`VERIFY_CART` приходит с `expected[]` (`sku`, `name`, `quantity`). Не совпало - `placement {success:false, reason:"CART_MISMATCH"}`.

**Поставщик** (`POST/PATCH /api/suppliers`): `skuSuffix` - приставка артикула, которой нет у поставщика (`"(OD)"`, несколько - через запятую);
убирается из `item.sku`, поиска и сверки, только если отделена пробелом в конце. `paymentMode` - `NONE` | `BALANCE` | `REQUISITES`, `paymentNote` - заметка.
При `REQUISITES` после успешного размещения создаётся тикет «Оплатить поставщику» с заметкой и переменными исполнителя `paymentDetails`/`requisites`, `paymentAmount`/`amount`.

### Нет товара у поставщика

```http
POST /api/orders/:id/unavailable
{"items": [
  {"itemId": 12, "reason": "OUT_OF_STOCK"},
  {"sku": "SH-1", "reason": "PRICE_CHANGED", "supplierPrice": 950},
  {"itemId": 13, "reason": "NOT_FOUND", "comment": "нет в поиске"}
], "screenshotKey": "auto-order/screenshot/..."}
```

Задание → `FAILED` (`failReason` = `OUT_OF_STOCK`, или `PRICE_CHANGED`, если проблема только в цене), позиции помечаются (`supplierIssue`, `supplierPrice`),
тикет HIGH «Нет товара у Фортуна для заказа CRM #1001» со списком товаров → **уведомление в Telegram**. Статус заявки в CRM - «Немає товару у постачальника».
`/retry` снимает пометки и возвращает задание в очередь.

Другие причины ошибки исполнитель передаёт в `/placement`: `{"success": false, "reason": "AUTH_FAILED" | "SITE_CHANGED" | "PRICE_CHANGED" | "OUT_OF_STOCK" | "CART_MISMATCH" | "OTHER", "error": "..."}`.

**Safe Schema:** если исполнитель не нашёл элемент - `POST /api/orders/:id/template-mismatch {selectorId, message, pageUrl?, screenshotKey?}` → тикет HIGH «Изменился сайт поставщика: Ниягара - Оформление заказа → Номер ТТН» (один на поставщика + поле, пока открыт; приходит в Telegram).

## Сервисные заявки в CRM

Панель: SalesDrive CRM → «Сервисные заявки». Задача по расписанию создаёт в SalesDrive заявку с указанным **статусом** и **товарами**
(один или несколько, по артикулу). Расписание: один раз (дата и время) или каждый день / по дням недели в указанное время
(часовой пояс `SALESDRIVE_TIMEZONE`). Задач может быть несколько.

- Создание: `POST {SALESDRIVE_URL}/api/orders` с тем же ключом `SALESDRIVE_API_KEY` (заголовок `X-Api-Key`; ключу нужно право на создание заявок),
  тело `{"getResultData": "1", "products": [{id, name, sku, costPerItem, amount}]}`. Затем статус: `PUT /api/orders/{id} {"statusId": …}`.
  Отдельный ключ формы не нужен (`SALESDRIVE_FORM_KEY` больше не используется - из `.env` можно удалить).
- Товар по артикулу ищется в нашей базе товаров (синхронизирована из CRM: `id` = ID товара в CRM, название, цена), затем в базе товаров
  OpenCart (`PRODUCT_LOOKUP_*`); не найден - уходит по артикулу с ценой из задачи (или 0). Цена в задаче важнее цены из базы.
- Запуск проверяется раз в минуту; задача «забирается» атомарно - заявка не создаётся дважды. Пропущенные запуски (сервис был выключен)
  выполняются один раз. Разовая задача после запуска выключается. Ошибка - тикет `service-order:<id>`; журнал запусков у каждой задачи.
- Если SalesDrive не вернул номер заявки, статус поставить нельзя - запуск помечается предупреждением (проверьте заявку в CRM).

| Метод | Путь | Описание |
|---|---|---|
| GET | `/api/service-orders` | задачи + `meta {apiKeyConfigured, timezone}` |
| POST | `/api/service-orders` | ADMIN: `{name, enabled, statusId, items[{sku, quantity, price?}], scheduleType: ONCE\|DAILY, runAt?, time?: "HH:mm", weekdays?: [1-7]}` |
| PATCH / DELETE | `/api/service-orders/:id` | ADMIN: изменить (следующий запуск пересчитывается) / удалить |
| POST | `/api/service-orders/:id/run` | ADMIN: создать заявку сейчас (расписание не меняется) → `{ok, crmOrderId, error}` |
| GET | `/api/service-orders/:id/runs` | журнал запусков (последние 50) |
| POST | `/api/service-orders/resolve` | `{items}` - что найдено по артикулам (название, цена, ID товара в CRM) |

BlackBox вынесен из вкладок SalesDrive CRM в отдельный пункт меню (`/blackbox`).

## Тестер селекторов и ИИ-помощник

Вкладки на странице шаблона поставщика. **Тестер** работает целиком в браузере: вставленный HTML разбирается без выполнения скриптов,
превью - в iframe `sandbox` без скриптов и с CSP без внешних загрузок. Выбор элемента мышью предлагает селекторы от надёжных
(id, name, data-*, текст кнопки) к рискованным (сгенерированные id и классы, путь по вёрстке) и считает совпадения. Вкладка
прогоняет все селекторы шаблона (с несохранёнными правками) по HTML.

**ИИ-помощник** (`/api/ai`, только ADMIN): модель получает спецификацию шаблона (действия, блоки, источники значений - из того же
справочника, что и сервер), данные поставщика, группы и способы доставки/оплаты, текущий шаблон или черновик редактора и HTML
(без скриптов, стилей, svg и base64, до `AI_MAX_HTML_CHARS`). JSON из ответа проверяется `saveTemplateSchema` и проверками
сохранения; есть ошибки - один круг исправления. В шаблон ничего не сохраняется: результат открывается в редакторе.

| Метод | Путь | Описание |
|---|---|---|
| GET | `/api/ai/status` | `{enabled, provider, model}` |
| POST | `/api/ai/template-assist` | ADMIN: `{supplierId, variant, messages[{role, content}], html?[{label, content}], draft?}` → `{reply, blocks[{kind, json, valid, errors}], repaired, truncated, model, usage}` |

Настройка (.env): `AI_API_KEY` (без него помощник выключен), `AI_PROVIDER` (`anthropic` | `openai` - любой OpenAI-совместимый API),
`AI_MODEL` (для anthropic по умолчанию `claude-sonnet-5-5`), `AI_BASE_URL`, `AI_MAX_TOKENS`, `AI_TIMEOUT_MS`, `AI_MAX_HTML_CHARS`,
`AI_RATE_PER_HOUR` (лимит запросов на пользователя).

## Поставщики: комментарии, авто-пауза, мониторинг

**Варианты комментария.** В карточке поставщика - список вариантов комментария (со `{{переменными}}`) и галочка «Чередовать».
С галочкой каждое новое задание получает следующий вариант по кругу (`commentCursor`) вместо комментария шаблона; вариант
закрепляется за заданием при первой выдаче исполнителю (`orders.comment_variant`), повторы получают тот же текст.

**Авто-пауза.** «Пауза после ошибок подряд» (`failStreakLimit`, пусто - выключено): столько заданий подряд закончились ошибкой
оформления - выдача заданий поставщика останавливается (`pausedAt`, `pauseReason`), задания ждут в очереди, тикет HIGH (→ Telegram).
«Нет товара» и «другая цена» не считаются; успешное оформление обнуляет серию. Снять - «Возобновить» в меню поставщика.

**Мониторинг у поставщика.** Шаблоны мониторинга на странице шаблонов поставщика (плитки «Статус заказа» и «Ожидание ТТН»):
исполнитель находит заказ по номеру у поставщика и читает статус (`READ fieldKey supplierStatus`) или ТТН (`READ fieldKey ttnNumber`).
- Статусы поставщика (вкладка «Статусы поставщика») собираются сами; для каждого можно выбрать статус CRM, отметить «Отмена»
  (тикет HIGH → Telegram, пометка «Отменён поставщиком» в задании и списке, проверки прекращаются) и «Конечный» (проверки прекращаются).
- Интервалы - в той же панели: статус раз в `statusCheckIntervalMin` (60 мин) в течение `statusCheckDays` (14 дн.); ТТН раз в
  `ttnCheckIntervalMin` (30 мин). С шаблоном «Ожидание ТТН» сервис ждёт ТТН `ttnWaitHours` (72 ч) вместо `TTN_TIMEOUT_MIN`.
- Неудачная проверка - один тикет MEDIUM на поставщика и вид проверки.

**Мониторинг через API поставщика.** Если у поставщика есть API, статус и ТТН проверяет сам сервис (`api-monitor`, раз в минуту
смотрит, каким заказам пора проверка), без исполнителя и шаблонов мониторинга. Заказ по-прежнему оформляется шаблоном.
- Каждое API - адаптер в коде: `src/modules/suppliers/api/<поставщик>.ts` + строка в `registry.ts`. Сейчас есть `opt-drop`.
  Новый поставщик с API: адаптер по его документации (`normalizeId`, `fetchOrders`), миграции не нужны.
- Включение - страница шаблонов поставщика, блок «API поставщика»: выбрать API, сохранить токен (шифруется, наружу не отдаётся),
  включить «Проверять статус и ТТН через API». Кнопки «Проверить подключение» и «Проверить заказы сейчас».
- Те же правила, что у проверок исполнителя: интервалы, `statusCheckDays`, `ttnWaitHours`, статусы поставщика и их сопоставление
  с CRM, отмена (тикет HIGH). Запрос - пачкой (у Opt-Drop до 30 номеров). Проверки такого поставщика исполнителю не выдаются.
- Номер у поставщика берётся из `supplierOrderId` (его читает шаблон оформления); у Opt-Drop «№ 48 665 367» → `48665367`.
- Статус узнаётся по **значению в API** (у Opt-Drop - код: `canceled`, `accepted:data_scan`), а **название** - для людей:
  по умолчанию подпись из API («Скасований»), его можно переименовать по-русски, сопоставление от этого не меняется.
  Кнопка «Заполнить статусы из API» добавляет все известные статусы адаптера сразу; вручную - название + значение в API.
- Новый статус из API сразу получает подсказку: у Opt-Drop `canceled` - отмена, `completed` и `returned` - конечные.
  Дальше отметки меняет только оператор. Миграция `20261223200000_supplier_status_code` переводит уже созданные
  статусы Opt-Drop с названий на коды (названия сохраняются).
- Ошибки: API не отвечает или токен неверный - ошибка в блоке API и один тикет на поставщика (HIGH при неверном токене),
  закрывается сам после успешного запроса. Заказ не найден в API или номер не подходит - тикет по заданию.
- Opt-Drop: статус словами как в кабинете («Прийнятий · Упаковано» - со статусом збірки), ТТН из `delivery.ttn`, перевозчик из `delivery.alias`.

| Метод | Путь | Кто | Описание |
|---|---|---|---|
| GET | `/api/suppliers/api-adapters` | `suppliers:read` | `[{key, label, maxBatch}]` |
| PATCH | `/api/suppliers/:id` | ADMIN | `{apiProvider: "opt-drop" \| null, apiMonitor: true}` |
| PUT / DELETE | `/api/suppliers/:id/api-token` | ADMIN | `{token}` / удалить (мониторинг через API выключается) |
| POST | `/api/suppliers/:id/api/test` | ADMIN | проверить подключение → `{ok, sampleId, sample, notFound, error?}` |
| POST | `/api/suppliers/:id/api/check` | ADMIN | проверить заказы сейчас → `{checked, ttn, statusChanged, canceled, notFound, badIds, error?}` |

| Метод | Путь | Кто | Описание |
|---|---|---|---|
| POST | `/api/checks/claim` | `orders:write` | взять проверку `{supplierId?, kind?}` → `{orderId, kind, checkToken, plan}` или 204 |
| POST | `/api/checks/:id/result` | `orders:write` | `{checkToken, success, fields: {supplierStatus?, ttnNumber?, carrier?}, error?, screenshotKey?}` |
| GET | `/api/orders/:id/plan?kind=STATUS` | `orders:read` | предпросмотр плана проверки |
| POST | `/api/suppliers/:id/pause`, `/resume` | ADMIN | пауза выдачи заданий / возобновление (обнуляет серию ошибок) |
| GET / POST | `/api/suppliers/:id/statuses` | чтение / ADMIN | статусы поставщика / добавить `{name, crmStatusId?, isCancel?, isFinal?}` |
| PATCH / DELETE | `/api/suppliers/:id/statuses/:statusId` | ADMIN | сопоставление статуса / удалить |

## Поставщики и доступы к кабинетам

| Метод | Путь | Кто | Описание |
|---|---|---|---|
| GET | `/api/suppliers`, `/:id` | `suppliers:read` | без секретов, с флагами `hasCredentials`, `hasCookies` |
| POST / PATCH | `/api/suppliers`, `/:id` | ADMIN | `{name, siteUrl, loginUrl, status}` |
| PUT / DELETE | `/api/suppliers/:id/credentials` | ADMIN | `{login, password}` - шифруются, cookies сбрасываются |
| GET | `/api/suppliers/:id/credentials` | ADMIN или `suppliers:credentials` | расшифрованные `login, password, cookies` |
| PUT / DELETE | `/api/suppliers/:id/cookies` | ADMIN или `suppliers:credentials` | Исполнитель сохраняет cookies после входа / сбрасывает протухшие |
| PUT | `/api/suppliers/:id/balance` | ADMIN или `orders:write` | `{balance}` - баланс кабинета (нужен `trackBalance: true`, иначе 409) |

**Баланс кабинета** (`trackBalance` в карточке поставщика): исполнитель присылает баланс и сумму списания (`placement.charged` / `balance`,
`heartbeat.balance` или переменные шаблона `charged` / `balance`). Последний баланс и списано за 30 дней - на странице поставщиков,
списание по заданию - колонка «Списано» в списке заданий (`supplierCharged`, `supplierBalance`).

Сценарий исполнителя: `GET credentials` → есть `cookies` - ставим и проверяем вход; нет или не подошли - `DELETE cookies`, вход по логину/паролю, `PUT cookies`.

## Файлы (S3)

Бакет приватный, ссылки - подписанные на `S3_PRESIGN_TTL_SEC` (1 ч). Тип файла определяется по содержимому, а не по расширению.
ТТН: PDF/PNG/JPEG; скриншоты: PNG/JPEG/WEBP; максимум `UPLOAD_MAX_MB` (15 МБ).

| Метод | Путь | Описание |
|---|---|---|
| POST | `/api/files` | multipart: `file`, `kind=TTN|SCREENSHOT|OTHER` → `{id, key, url, ...}` |
| GET | `/api/files` | список - только пользователи панели (по API-ключу 403) |
| GET | `/api/files/:id` | метаданные со свежей ссылкой; API-ключу - только ТТН задания в работе или свой файл, иначе 404 |
| GET | `/api/files/:id/download` | 302 на файл (те же ограничения для ключа) |
| DELETE | `/api/files/:id` | ADMIN, если файл нигде не используется |
| GET | `/api/orders/:id/screenshots` | панель: скриншоты задания (шаг, фаза, ссылка); в списке заданий - `screenshotCount` |
| POST | `/api/files/rotation/preview` | панель: `{rotation?}` - сколько скриншотов есть и сколько удалит ротация (можно с несохранёнными настройками) |
| POST | `/api/files/rotation/run` | ADMIN: удалить по сохранённым правилам сейчас |
| POST | `/api/orders/:id/ttn-file` | multipart `file` - PDF ТТН сразу к заданию |
| POST | `/api/tickets/:id/screenshots` | multipart `files` (до 10) |

### Ротация скриншотов

Настройки → «Ротация скриншотов» (`PATCH /api/settings {"screenshotRotation": {...}}`): раз в час удаляются из S3 и из `files`
скриншоты заданий в выбранных статусах старше N дней (`rules: [{statuses, afterDays}]`, действует самый короткий подходящий срок),
скриншоты без задания старше `orphanDays` (null - не трогать). `keepTicketShots` (по умолчанию да) - не удалять приложенные к тикетам,
`keepErrorShots` - не удалять снятые при ошибке. По умолчанию выключена; за запуск - не больше 5000 файлов.

### PDF ТТН из SalesDrive

Только для заданий «по нашей ТТН, номер + PDF» (см. выше): когда в задании появляется ТТН, сервис сам скачивает PDF.
Ссылка - общая `SALESDRIVE_TTN_PDF_URL` (миграция `20261225000000_delivery_pdf_code`):

```
{base}/{delivery_code}/print-marking/{ttn}/1/?formId=1
```

`{base}` - адрес SalesDrive, `{ttn}` - номер, `{delivery_code}` - **код страницы службы доставки** в SalesDrive, задаётся у каждого
способа доставки (панель → Настройки → «PDF ТТН по способам доставки», поле `ttnPdfCode` в `/api/delivery-methods`):
`nova-poshta`, `ukrposhta` и т.д. Для Новой почты без кода - `nova-poshta`; у остальных без кода PDF не скачивается (файл загружают вручную).
У способа можно задать и **свою полную ссылку** (`ttnPdfUrl`) - она важнее кода. Старая общая ссылка без `{delivery_code}`
(`{base}/nova-poshta/...`) работает, как раньше, только для Новой почты - замените её или оставьте переменную пустой.

Для остальных служб без ссылки PDF не скачивается (в задании - `ttnPdfLastError`, файл загружают вручную).

Для Новой почты сервис сначала запрашивает `{base}/nova-poshta/print-marking/{ttn}/2/?formId=1`.
Если произошла ошибка, истекло время ожидания или вместо PDF пришла, например, HTML-страница, сервис сразу запрашивает
`{base}/nova-poshta/print-marking/{ttn}/1/?formId=1`. При успехе первого запроса второй не выполняется.
Этот порядок одинаков для стандартных ссылок НП, даже если в шаблоне указано `/1/` или `/2/`. Номер ТТН и `formId=1` сохраняются.
Ручная загрузка проверяет адреса заново даже после исчерпания лимита. Успешная загрузка очищает ошибку PDF, статус заказа не меняется.
Оба адреса учитываются как одна попытка. При неудаче в `ttnPdfLastError` остаются причины по обоим адресам.
Это работает при фоновой и ручной загрузке. Для остальных адресов по-прежнему используется только заданная ссылка.

Сервис сохраняет полученный PDF в S3 как `TTN-{ttn}.pdf`. Ссылка доступна в `ttnFileDownloadUrl` задания.
Ошибка записи в S3 не вызывает повторную загрузку со второго адреса в этой же попытке.
Первая попытка - сразу, потом повторы в watchdog: 1 мин, 2, 4 … до 2 ч, всего `SALESDRIVE_TTN_PDF_MAX_ATTEMPTS` (10), затем тикет.
Ошибка последней попытки - в поле `ttnPdfLastError`. Смена номера ТТН сбрасывает старый файл и качает заново.

| Метод | Путь | Описание |
|---|---|---|
| POST | `/api/orders/:id/ttn-file/fetch` | скачать PDF из SalesDrive сейчас |
| GET | `/api/orders/:id/ttn-file` | 302 на PDF ТТН |

Если ссылка начнёт требовать авторизацию - `SALESDRIVE_TTN_PDF_SEND_API_KEY=true`:
ключ API уходит только на адрес SalesDrive, ссылки способов доставки на другие сайты его не получают.

Загруженный файл можно привязать по `key`: `ttnFileKey` в `/orders/:id/ttn`, `screenshotKey` в `/placement` и `/marketplace`, `screenshotKeys` в `POST /tickets`.
В ответе по заданию поле `ttnFileDownloadUrl` - готовая ссылка на PDF ТТН.
`GET /api/health?deep=1` проверяет доступ к бакету.

Пример запроса исполнителя (curl):
```bash
curl -H "X-API-Key: $KEY" -F kind=SCREENSHOT -F file=@error.png https://host/api/files
curl -H "X-API-Key: $KEY" -F file=@ttn.pdf https://host/api/orders/15/ttn-file
```

## Тикеты

`GET /api/tickets?status=OPEN,PROCESSING&severity=&crmId=1001&hasOrder=yes&supplierId=&kind=placement,site&search=&createdFrom=&createdTo=` (фильтры - в docs/API.md; типы - `GET /api/tickets/kinds`) · `POST /api/tickets` (Исполнитель, `tickets:write`: `{title, message, severity, orderId?, screenshots: [{url}]}`) · `PATCH /api/tickets/:id {status}`.

## Настройки сервиса

Меняются на лету, без перезапуска - в панели (`/api/settings`) или в Telegram-боте. Хранятся в БД (`app_settings`).

| Метод | Путь | Кто |
|---|---|---|
| GET | `/api/settings` | любой пользователь панели |
| PATCH | `/api/settings` | ADMIN, частичное обновление |

### Чек-лист настройки

`GET /api/settings/checklist` (и `/setup` в боте) - 11 пунктов: подключение SalesDrive, поля заявки (проверяются на реальной заявке), запись в CRM,
справочник статусов, колонка статуса, мониторинг отказов, поставщики и режим отправки, шаблоны и доступы поставщиков, S3, API-ключ исполнителя, Telegram.
У каждого - `status` (`ok` / `warn` / `off`), `details` и `todo` (что сделать).

### Статусы заявки CRM (`crmStatuses`)

Справочник статусов вашего SalesDrive, с которыми работает сервис. **ID можно оставить пустым и указать позже** (в боте: ⚙️ Настройки → 🗂 Статусы CRM → ✏️).
По умолчанию: «Відмова» и «Скасовано» с ролью «отказ», без ID.

| Роль | Что значит |
|---|---|
| `REFUSAL` | статус означает отказ покупателя (мониторинг отказов) |
| `ON_PLACED` | сервис ставит этот статус, когда заказ размещён у поставщика |
| `ON_TTN` | … когда получена ТТН |
| `ON_FAILED` | … при ошибке автозаказа |

```http
PATCH /api/settings
{"crmStatuses": {"items": [
  {"name": "Відмова",   "id": null, "roles": ["REFUSAL"]},
  {"name": "Скасовано", "id": 14,   "roles": ["REFUSAL"]},
  {"name": "Розміщено у постачальника", "id": 30, "roles": ["ON_PLACED"]}
]}}
```

Роли `ON_*` в справочнике заменяют `SALESDRIVE_STATUS_ON_*` из `.env` (`.env` - запасной вариант). Статус с ролью отказа не может совпадать со статусом, который ставит сервис (400).

### Колонка «Статус автозамовлення» (`crmTaskStatusValues`)

`PATCH /api/settings {"crmTaskStatusValues": {"values": {"PLACED": 12, "OUT_OF_STOCK": 15, "QUEUED": null}}}` - ID опций списка для кодов статуса (`null` - писать текст). В боте: 🧭 Колонка статуса.

Каждая смена статуса - запрос к SalesDrive (тратит лимиты). Выключить и выбрать, что передавать (панель → Настройки → эта карточка):
- `{"crmTaskStatusValues": {"enabled": false}}` - колонку не писать совсем (включили - отправятся актуальные статусы, до 200 за проход);
- `{"crmTaskStatusValues": {"skip": ["QUEUED", "PROCESSING"]}}` - эти статусы не передавать: смена на такой статус запроса не делает,
  в CRM остаётся последний переданный. Неизвестный код → 400. PATCH только с `values` не меняет `enabled` и `skip`.
Номер у поставщика (`SALESDRIVE_FIELD_SUPPLIER_ORDER`) и ТТН пишутся отдельно, эти настройки их не касаются.

### Справочники из CRM

Способы оплаты, способы доставки и статусы заявки можно загрузить из SalesDrive, не вводя вручную:
`POST /api/crm/dictionaries/import` (ADMIN) или в боте: Настройки → 🗂 Статусы CRM → «⬇️ Загрузить из CRM».
3 запроса из лимита SalesDrive, ничего не удаляется, роли статусов сохраняются. Подробно - `docs/API.md`.

## Мониторинг отказов покупателя (`refusalMonitoring`)

```http
PATCH /api/settings
{"refusalMonitoring": {
  "enabled": true,              // включить мониторинг
  "statusIds": [],              // доп. ID статусов отказа (основное - справочник crmStatuses, роль REFUSAL)
  "intervalSec": 300,           // таймаут: как часто проверять SalesDrive (мин. 120 с)
  "windowHours": 72,            // сколько часов после создания задания следить за отказом
  "useRejectionReason": true,   // заполненная «причина отказа» в заявке = отказ
  "autoCancelBeforeSupplier": true  // отказ до отправки поставщику - снять задание
}}
```

Как ловится отказ:
- **при обычной синхронизации** заданий - по статусу и причине отказа;
- **отдельным опросом** раз в `intervalSec`: `filter[statusId][]` = статусы отказа, изменённые с прошлой проверки. Ловит и заявки, у которых при отказе сняли «Автозамовлення» или которые не попадают в доп. фильтры синхронизации. Каждая проверка - минимум 1 запрос из лимита SalesDrive (1000/сутки): при 300 с - 288 в сутки.

Что происходит - зависит от этапа:

| Этап | Действие | Тикет / Telegram |
|---|---|---|
| до отправки поставщику | задание снимается (`autoCancelBeforeSupplier`), исполнитель его не получит | MEDIUM |
| во время оформления (исполнитель работает) | - | **CRITICAL**: «проверьте и отмените заказ у поставщика» |
| после размещения у поставщика | - | HIGH: «отмените заказ у поставщика (номер заказа …)» |
| после создания ТТН | - | HIGH: «отмените заказ и ТТН …» |

В задании: `refusedAt`, `refusalStage`, `rejectionReasonId`; в колонке CRM - «Відмова покупця». Один отказ - одно уведомление.
Статусы, которые сервис сам ставит заявке (`SALESDRIVE_STATUS_ON_PLACED / _ON_TTN / _ON_FAILED`), нельзя указать как статусы отказа - иначе своя запись «ошибка» будет принята за отказ (сервис вернёт 400).

| Метод | Путь | Описание |
|---|---|---|
| GET | `/api/crm/refusals/status` | настройки, последняя проверка, отказы сегодня по этапам |
| POST | `/api/crm/refusals/run` | проверить сейчас |

В боте: `/monitoring` (или ⚙️ Уведомления → 🛡 Мониторинг отказов) - вкл/выкл, интервал 2/5/10/15/30 мин, окно 24/48/72/168 ч, автоснятие, «по причине отказа», «проверить сейчас»; статусы отказа - `/refusal_statuses 13,14`. В `/status` - «Отказы сегодня».

## Telegram-бот (grammY)

Управление сервисом из Telegram. Включается токеном от @BotFather: `TELEGRAM_BOT_TOKEN`.
Режим `TELEGRAM_MODE=polling` (по умолчанию) не требует публичного адреса; `webhook` - Telegram шлёт обновления на
`TELEGRAM_WEBHOOK_URL` (= `https://<домен>/api/telegram/webhook`), запрос проверяется по `TELEGRAM_WEBHOOK_SECRET`.
Если Telegram недоступен при старте - сервис работает, бот повторяет запуск раз в минуту.

### Доступ

Бот отвечает только привязанным пользователям сервиса, права - по роли пользователя (ADMIN / OPERATOR).

**Стартовый администратор** (без панели и кодов):
1. Напишите боту что угодно - он ответит «Нет доступа» и покажет **ваш Telegram ID**.
2. Впишите его в `.env`: `TELEGRAM_ADMIN_IDS=123456789` (несколько - через запятую), перезапустите сервис.
3. Отправьте боту `/start` - бот создаст пользователя-админа `tg_<ID>` и привяжет Telegram. Дальше - `/setup`.

**Остальные пользователи** - код привязки (живёт 10 мин, одноразовый):
- из панели: `POST /api/telegram/link-code` → `{code, command, deepLink}`;
- из консоли сервера: `npm run tg:link-code -- <логин или email>`;
- затем открыть `deepLink` или отправить боту `/start <код>`.

Бан пользователя в панели сразу закрывает доступ в боте. Только личные чаты, группы игнорируются.

| Метод | Путь | Описание |
|---|---|---|
| POST | `/api/telegram/link-code` | код привязки для текущего пользователя |
| GET / DELETE | `/api/telegram/me` | своя привязка / отвязать |
| GET / DELETE | `/api/telegram/links`, `/:id` | ADMIN: все привязки |

### Возможности

| Раздел | Что можно | Кто |
|---|---|---|
| 📊 Статус (`/status`) | очередь по статусам, выполнено сегодня, CRM (последний опрос, ошибка, лимиты), очередь записи в CRM, открытые тикеты, S3 | все |
| 📦 Задания (`/orders`, `/order 1001`, или просто номер заявки) | список с фильтром, карточка: поставщик, получатель (телефон замаскирован), доставка, ТТН, товары, ошибка, «почему не в работе»; **вернуть в очередь, снять, назначить поставщика, скачать PDF ТТН из CRM, открыть PDF** | все |
| 🎫 Тикеты (`/tickets`) | открытые тикеты, карточка, скриншоты, **закрыть / в работу**, переход к заданию | все |
| 🔄 CRM (`/crm`, `/sync`) | синхронизировать сейчас, отправить очередь записи, ошибки записи с повтором | все |
| | **пауза/возобновление опроса, интервал** 2/3/5/10 мин | ADMIN |
| 🏭 Поставщики (`/suppliers`) | список с режимом ТТН: 🚚 поставщик · 🏷 наша (номер) · 📄 наша (номер + PDF) | все |
| | **переключение режима** | ADMIN |
| 🔑 API-ключи (`/keys`) | список, последнее использование, **вкл/выкл, отзыв** (создание - только в панели) | ADMIN |
| 🧙 Мастер (`/setup`) | чек-лист всей настройки (11 пунктов ✅/⚠️/⏸ с подсказкой «что сделать»), по шагам ◀️ / Далее ▶️, на каждом шаге - кнопки раздела | все (изменять - ADMIN) |
| ⚙️ Настройки (`/config`) | все разделы по отдельности: статусы CRM, колонка статуса, мониторинг отказов, синхронизация, поставщики, ключи, уведомления, проверка CRM | все (изменять - ADMIN) |
| 🗂 Статусы CRM | справочник: название, ID, роли; **✏️ ID** и **➕ Добавить** - значение вводится сообщением в бот (`/cancel` - отмена) | ADMIN |
| 🧭 Колонка статуса | ID опции списка для каждого из 17 статусов (сообщением), «↩️ Сбросить» - писать текст | ADMIN |
| 🔌 Проверить CRM | берёт 1 заявку из SalesDrive и показывает, какие поля найдены | все |
| 🔔 Мои уведомления (`/settings`) | вкл/выкл, минимальная важность, отвязать Telegram | все |
| 🛡 Мониторинг отказов (`/monitoring`) | состояние, отказы сегодня, проверить сейчас | все |
| | **вкл/выкл, интервал, окно, автоснятие, `/refusal_statuses`** | ADMIN |

### Уведомления

Каждый новый тикет (ошибки размещения, нет ТТН, ошибки CRM, неизвестный поставщик…) приходит привязанным пользователям
с важностью не ниже выбранной (по умолчанию MEDIUM), с кнопками «Открыть», «Задание», «Закрыть».
Повторы одной и той же проблемы не спамят - тикет не дублируется, пока открыт.
Если пользователь заблокировал бота - уведомления ему выключаются.

## Что изменено в существующем коде

- `customers.phone`: `Int` → `String` (номер 380XXXXXXXXX не помещается в INTEGER), уникальный.
- `orders`: `original_id` уникальный; способы оплаты/доставки необязательны (в CRM могут быть неизвестные коды); добавлены поля задания.
- `order_items`: снята уникальность `(order_id, product_id)` - один товар может быть в заказе в разных вариантах (размер/цвет); добавлены `name, sku, variant, skip_ttn`.
- Миграция `20261213220000_ttn_mode_templates` создаёт столбцы `name` в `suppliers_templates`, `suppliers_forms`, `suppliers_forms_selectors` - в исходной схеме Prisma они были, а в миграциях нет.
- `products.crm_id`, `supplies.*` (доступы), `tickets.order_id / dedupe_key`, таблица `files`.
- Миграция `20261213170000_encryption_s3` удаляет старые refresh-токены - всем нужно войти заново. API-ключи, созданные до перехода на bcrypt, продолжают работать.
- `delivery-methods`: подключены роуты (файл был пустой); исправлены `getById` (не было `throw`) и `create` (всегда падал с 404).
- Все существующие роуты (`products`, `payment-methods`, `delivery-methods`) теперь требуют авторизацию.
