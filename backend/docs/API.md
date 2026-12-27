# API бэкенда «Автозаказ у поставщика»

Все пути - с префиксом **`/api`** (например, `http://localhost:3000/api/orders`).
Тела запросов и ответов - JSON (`Content-Type: application/json`), кроме загрузки файлов (`multipart/form-data`).

Содержание:

1. [Авторизация](#1-авторизация)
2. [Ошибки и лимиты](#2-ошибки-и-лимиты)
3. [Сервис](#3-сервис-health)
4. [Вход и сессии - `/auth`](#4-вход-и-сессии--auth)
5. [Пользователи - `/users`](#5-пользователи--users)
6. [API-ключи - `/api-keys`](#6-api-ключи--api-keys)
7. [Задания - `/orders`](#7-задания--orders)
8. [Работа исполнителя: порядок вызовов](#8-работа-исполнителя-порядок-вызовов)
9. [План и шаблон для исполнителя - `/orders/:id/plan`](#9-план-и-шаблон-для-исполнителя)
10. [Поставщики - `/suppliers`](#10-поставщики--suppliers)
11. [Шаблоны поставщиков - `/suppliers/:id/template`, `/templates`](#11-шаблоны-поставщиков)
12. [Тикеты - `/tickets`](#12-тикеты--tickets)
13. [Файлы - `/files`](#13-файлы--files)
14. [CRM SalesDrive - `/crm`](#14-crm-salesdrive--crm)
    - [ИИ-помощник - `/ai`](#14a-ии-помощник--ai)
    - [Сервисные заявки - `/service-orders`](#14b-сервисные-заявки--service-orders)
15. [Настройки - `/settings`](#15-настройки--settings)
16. [Telegram - `/telegram`](#16-telegram--telegram)
17. [Справочники: товары, способы оплаты и доставки](#17-справочники)
18. [Справочник значений (статусы, режимы, причины)](#18-справочник-значений)

---

## 1. Авторизация

Два вида доступа:

| Кто | Как передать | Где используется |
|---|---|---|
| **Пользователь панели** (ADMIN / OPERATOR) | `Authorization: Bearer <accessToken>` | панель, управление |
| **API-ключ** (исполнитель и интеграции) | `X-API-Key: ao_…` или `Authorization: ApiKey ao_…` | Исполнитель: задания, файлы, тикеты |

- **Access-токен** живёт `JWT_ACCESS_TTL` (по умолчанию 15 мин). Обновление - `POST /auth/refresh`.
- **Refresh-токен** приходит в httpOnly-cookie `ao_rt` (путь `/api/auth`), можно передать и в теле `{ "refreshToken": "…" }`.
- **Роли пользователей:** `ADMIN` - всё; `OPERATOR` - просмотр и работа с заданиями без опасных действий.
  Роль проверяется по БД (бан и понижение действуют в течение ~15 с).
- **API-ключ** имеет набор прав (scopes, см. [§6](#6-api-ключи--api-keys)), может быть ограничен списком IP и лимитом запросов в минуту.

Обозначения в таблицах ниже, колонка «Доступ»:

| Обозначение | Значит |
|---|---|
| `-` | без авторизации |
| `user` | любой пользователь панели |
| `ADMIN` | только пользователь-администратор |
| `scope:x` | пользователь панели **или** API-ключ с правом `x` |
| `ADMIN / scope:x` | администратор **или** API-ключ с правом `x` |
| `key` | только API-ключ |

---

## 2. Ошибки и лимиты

Формат ошибки:

```json
{ "message": "Текст ошибки", "details": { } }
```

Ошибка валидации (400):

```json
{ "message": "Validation failed", "errors": { "body": { "deliveryNumber": ["Too small: expected string to have >=5 characters"] } } }
```

| Код | Когда |
|---|---|
| 400 | неверные данные запроса |
| 401 | нет/просрочен токен или ключ |
| 403 | нет прав (роль, scope, IP не в белом списке ключа) |
| 404 | не найдено (в т.ч. файл, недоступный ключу - чтобы не раскрывать существование) |
| 409 | конфликт состояния: задание взято другим исполнителем, недопустимый переход статуса, задание в работе у исполнителя |
| 413 | файл больше `UPLOAD_MAX_MB` (по умолчанию 15 МБ) |
| 429 | слишком часто: лимит входа, лимит ключа, лимит SalesDrive, ручной запуск чаще раза в минуту. Заголовок `Retry-After` |
| 502 | ошибка SalesDrive (`upstreamStatus`) |
| 503 | сервис не настроен (нет ключа SalesDrive, нет Telegram) |

Лимиты:
- `POST /auth/register`, `/auth/login`, `/auth/2fa/verify`, `/auth/refresh` - `AUTH_RATE_LIMIT_PER_MIN` (20) в минуту на IP.
- Вход: блокировка после серии неудачных попыток по IP, по паре «пользователь + IP» и по пользователю.
- API-ключ: `rateLimitPerMinute` ключа (если задан).
- Ручные запуски CRM (`/crm/sync/run`, `/crm/outbox/flush`, `/crm/refusals/run`) - не чаще `MANUAL_ACTION_MIN_INTERVAL_SEC` (60 с).

Списки возвращаются так: `{ "items": [...], "total": 120, "page": 1, "limit": 50 }` (параметры `page`, `limit` ≤ 100).

---

## 3. Сервис (health)

| Метод | Путь | Доступ | Описание |
|---|---|---|---|
| GET | `/health` | - | `{ "status": "ok" }`. С `?deep=1` и входом пользователя - ещё и проверка S3: `{ "status": "ok", "s3": {...} }` |

---

## 4. Вход и сессии - `/auth`

| Метод | Путь | Доступ | Описание |
|---|---|---|---|
| POST | `/auth/register` | см. ниже | создать пользователя |
| POST | `/auth/login` | - | вход |
| POST | `/auth/2fa/verify` | - | второй шаг входа с 2FA |
| POST | `/auth/refresh` | - (refresh-токен) | новая пара токенов |
| POST | `/auth/logout` | - (refresh-токен) | выйти из текущей сессии |
| POST | `/auth/logout-all` | user | выйти со всех устройств |
| GET | `/auth/me` | user | текущий пользователь |
| GET | `/auth/sessions` | user | активные сессии |
| POST | `/auth/change-password` | user | сменить пароль (все сессии завершаются) |
| POST | `/auth/2fa/setup` | user | начать подключение 2FA |
| POST | `/auth/2fa/enable` | user | включить 2FA |
| POST | `/auth/2fa/disable` | user | выключить 2FA (все сессии завершаются) |

### POST `/auth/register`

```json
{ "email": "admin@shop.ua", "username": "admin", "password": "Passw0rd1", "role": "OPERATOR" }
```

- `username`: 3-32 символа, латиница, цифры, `_ . -`. `password`: 8-128 символов, буквы и цифры. `role` - `ADMIN` | `OPERATOR` (по умолчанию OPERATOR).
- **Первый пользователь** (база пустая) создаётся только с заголовком `X-Bootstrap-Token: <BOOTSTRAP_TOKEN из .env>` и становится ADMIN.
  Альтернатива без API: `npm run user:create-admin <email> <login>`.
- Дальше - только ADMIN (Bearer).

Ответ `201`: пользователь (без пароля).

### POST `/auth/login`

```json
{ "login": "admin", "password": "Passw0rd1" }
```

`login` - email или username. Ответ:

```json
{ "accessToken": "eyJ…", "tokenType": "Bearer", "expiresIn": "15m", "user": { "id": 1, "username": "admin", "role": "ADMIN", … } }
```

+ cookie `ao_rt` с refresh-токеном. Если у пользователя включена 2FA:

```json
{ "twoFactorRequired": true, "challengeToken": "…" }
```

### POST `/auth/2fa/verify`

```json
{ "challengeToken": "…", "code": "123456" }
```

Ответ - как у успешного входа. Один и тот же код дважды не принимается.

### POST `/auth/refresh`, `/auth/logout`

Тело необязательно (токен берётся из cookie `ao_rt`) или `{ "refreshToken": "…" }`.
`refresh` → новая пара (старый refresh-токен гасится). Повтор уже заменённого токена, если его преемник ещё не использован (ответ не дошёл до браузера), - тоже новая пара, сессия живёт; если преемник уже использован - отзыв всей цепочки сессии (кража).
`logout` → `204`.

### POST `/auth/change-password`

```json
{ "currentPassword": "Old1pass", "newPassword": "New1pass" }
```

→ `204`.

### 2FA

1. `POST /auth/2fa/setup` → `{ "secret": "BASE32…", "otpauthUrl": "otpauth://totp/…" }` - показать QR из `otpauthUrl`.
2. `POST /auth/2fa/enable` `{ "code": "123456" }` → `{ "twoFactorEnabled": true }`.
3. `POST /auth/2fa/disable` `{ "password": "…", "code": "123456" }` → `{ "twoFactorEnabled": false }`.

---

## 5. Пользователи - `/users`

| Метод | Путь | Доступ | Описание |
|---|---|---|---|
| GET | `/users?search=` | ADMIN | список пользователей |
| PATCH | `/users/:id` | ADMIN | `{ "role": "ADMIN" \| "OPERATOR", "isBanned": true }` - смена роли/бан завершает сессии пользователя |

Создание пользователей - `POST /auth/register` от имени ADMIN.

---

## 6. API-ключи - `/api-keys`

| Метод | Путь | Доступ | Описание |
|---|---|---|---|
| GET | `/api-keys/whoami` | key | информация о своём ключе (id, имя, scopes) |
| GET | `/api-keys/scopes` | ADMIN | список прав с описанием |
| GET | `/api-keys?isActive=&includeRevoked=` | ADMIN | список ключей |
| GET | `/api-keys/:id` | ADMIN | ключ |
| POST | `/api-keys` | ADMIN | создать ключ |
| PATCH | `/api-keys/:id` | ADMIN | изменить |
| POST | `/api-keys/:id/regenerate` | ADMIN | перевыпустить (старый перестаёт действовать) |
| DELETE | `/api-keys/:id` | ADMIN | отозвать → `204` |

### POST `/api-keys`

```json
{
  "name": "Исполнитель основной",
  "description": "Сервер исполнителя",
  "scopes": ["orders:read", "orders:write", "tickets:write", "dictionaries:read", "files:read", "files:write", "suppliers:read", "suppliers:credentials"],
  "allowedIps": ["10.0.0.5", "192.168.1.0/24"],
  "rateLimitPerMinute": 120,
  "expiresInDays": 365
}
```

- `scopes` не указаны - набор исполнителя по умолчанию (как в примере). `expiresAt` (дата) или `expiresInDays`.
- Ответ `201` содержит **полный ключ `key`** (`ao_xxxxxxxx_…`) - он показывается один раз; в БД хранится только хэш.

PATCH принимает `name`, `description`, `scopes`, `allowedIps`, `rateLimitPerMinute`, `isActive`, `expiresAt`.

### Права (scopes)

| Scope | Что даёт |
|---|---|
| `*` | всё, что доступно по ключу |
| `orders:read` | чтение заданий и плана |
| `orders:write` | взять задание, отчёты исполнителя (размещение, ТТН, маркетплейс, нет товара, heartbeat) |
| `orders:raw` | исходный JSON заявки CRM (`includeRaw=true`, содержит ПДн) - **не входит** в набор исполнителя |
| `tickets:read` / `tickets:write` | чтение / создание тикетов |
| `products:read` / `products:write` | товары |
| `dictionaries:read` / `dictionaries:write` | способы оплаты и доставки |
| `crm:sync` | статус синхронизации, очередь записи в CRM, ручные запуски (вместе с ролью) |
| `files:read` / `files:write` | скачивание / загрузка файлов |
| `suppliers:read` | поставщики и шаблоны |
| `suppliers:credentials` | расшифрованные логин/пароль/cookies кабинета поставщика, сохранение cookies |

---

## 7. Задания - `/orders`

Задание = заявка CRM с галочкой «Автозамовлення», которую исполнитель оформляет у поставщика.

| Метод | Путь | Доступ | Описание |
|---|---|---|---|
| GET | `/orders` | scope:orders:read | список с фильтрами |
| GET | `/orders/stats` | scope:orders:read | количество по статусам `{ "NEW": 3, "FAILED": 1, … }` |
| GET | `/orders/:id` | scope:orders:read | задание |
| GET | `/orders/crm/:crmId` | scope:orders:read | задание по номеру заявки CRM |
| GET | `/orders/:id/plan?kind=` | scope:orders:read | план заполнения сайта поставщика ([§9](#9-план-и-шаблон-для-исполнителя)); `kind=STATUS` / `TTN` - план проверки заказа у поставщика |
| POST | `/orders/claim` | scope:orders:write | **Исполнитель:** взять следующее задание |
| POST | `/orders/:id/heartbeat` | scope:orders:write | **Исполнитель:** «ещё работаю» |
| POST | `/orders/:id/placement` | scope:orders:write | **Исполнитель:** результат размещения заказа |
| POST | `/orders/:id/unavailable` | scope:orders:write | **Исполнитель:** товара нет / не найден / другая цена |
| POST | `/orders/:id/ttn` | scope:orders:write | **Исполнитель:** ТТН поставщика |
| POST | `/orders/:id/ttn-file` | scope:orders:write + files:write | загрузить PDF ТТН (multipart, поле `file`) |
| GET | `/orders/:id/ttn-file` | scope:orders:read + files:read | 302 на PDF ТТН (или `{ "url": … }`) |
| POST | `/orders/:id/ttn-file/fetch` | scope:orders:write + files:read | скачать PDF ТТН из SalesDrive заново |
| POST | `/orders/:id/marketplace` | scope:orders:write | **Исполнитель:** результат установки ТТН на маркетплейс |
| POST | `/orders/:id/template-mismatch` | scope:orders:write + tickets:write | **Исполнитель:** сайт поставщика изменился → тикет |
| PATCH | `/orders/:id` | user | ручное управление заданием |
| POST | `/orders/:id/manual` | user / ADMIN | ручной отказ, статус задания или запись статуса в SalesDrive |
| POST | `/orders/:id/retry` | user | вернуть в очередь |
| POST | `/orders/:id/crm-resync` | user | загрузить заявку из CRM заново (даже без изменений) → `{ outcome, order }` |
| POST | `/orders/:id/ttn-wait` | user | ТТН не пришла вовремя - снова ждать её `{ hours? }` |
| POST | `/orders/:id/decision` | user | товар есть на нашем складе: откуда отправка ([ниже](#post-ordersiddecision--откуда-отправка-панель)) |
| POST | `/orders/:id/stock-check` | user | перепроверить товары по базе и остатки склада. Для FAILED только справочная проверка, без возврата в очередь |
| POST | `/orders/:id/stock-check/skip` | user | пропустить проверку по базе (задание сразу доступно исполнителю) |
| POST | `/orders/:id/buyer-check` | user | перепроверить покупателя в BlackBox (мимо кэша) → задание |
| POST | `/orders/:id/buyer-check/skip` | user | пропустить проверку BlackBox (`buyerRisk: SKIPPED`); 409 - уже проверен |

### GET `/orders` - параметры

| Параметр | Пример | |
|---|---|---|
| `taskStatus` | `NEW,FAILED` | один или несколько статусов через запятую. Дополнительно доступны `WAITING_TOP_UP` (ожидание пополнения) и `REFUSED` (отказ покупателя) |
| `supplierId` | `3` | |
| `supplierStatusIds` | `4,7` | ID статусов поставщиков |
| `deliveryMethodIds` | `2,3` | ID способов доставки из `/delivery-methods` |
| `paymentMethodIds` | `1,5` | ID способов оплаты из `/payment-methods` |
| `includeTotals` | `true` | добавить `totals` по всей выборке |
| `autoOrder`, `setupTransportNumber` | `true` | |
| `search` | `1001` / `0501234567` / ТТН | номер CRM, телефон, ТТН, номер заказа поставщика |
| `createdFrom`, `createdTo` | `2026-12-01` | |
| `page`, `limit` | `1`, `50` | |
| `includeRaw` | `true` | исходный JSON CRM: только ADMIN или ключ с `orders:raw` (иначе 403) |

Способы доставки и оплаты выбираются по внутренним ID. Можно передать до 100 значений для каждого фильтра. Внутри списка достаточно совпадения одного значения, разные фильтры действуют одновременно.

Фильтр `WAITING_TOP_UP` выбирает задания в статусе `NEW`, для которых известна закупка и актуального баланса поставщика недостаточно. Он не меняет статус задания в базе или CRM. При выборе нескольких статусов достаточно совпадения с любым из них.

По умолчанию панель скрывает сводку и не запрашивает расчёт. Администратор может включить её для всех пользователей через «Настройки» → «Список заданий» (`PATCH /settings` с телом `{"orderView":{"showTotals":true}}`). Это настройка отображения, она не ограничивает доступ к API.

При `includeTotals=true` ответ содержит итоги в гривнах по всем страницам. Денежные значения приходят строками. Если нет данных для всей суммы, значение равно `null`. Для пустой выборки все суммы равны нулю.

| Поле totals | Что входит |
|---|---|
| `sales` | Сумма `paymentAmount` из CRM, включая предоплату |
| `purchase` | Сохранённые закупочные цены × количество, округление вверх до копеек по заказу |
| `profit` | Плановая прибыль по всем выбранным статусам. Учитываются только заказы с известными суммой CRM и полной закупкой. Комиссии и доставка отдельно не вычитаются |
| `payable` | Сумма положительных остатков закупки после зарегистрированных списаний, по каждому заказу отдельно |
| `unconfirmed`, `unconfirmedCount` | Отдельная закупочная сумма и число уже оформленных или потенциально оформленных заказов без сведений о списании |
| `missingSales`, `missingPurchase`, `missingProfit`, `missingPayment` | Число заказов с неполными данными для каждого расчёта |

Для последних двух денежных показателей учитываются условия оплаты поставщику. Отмены, отказы, возвраты, свой склад и заказы без оплаты поставщику при оформлении исключаются. Платежи по реквизитам, о которых сервис не получил сведений, требуют ручной сверки. Баланс на счету поставщика не вычитается из суммы к оплате.

### Объект задания (основные поля)

```json
{
  "id": 42,
  "originalId": "1001",
  "taskStatus": "NEW",
  "blockedReason": null,
  "supplierId": 3,
  "supplier": { "id": 3, "name": "Фортуна", "code": "MLF", "ttnMode": "BOTH", "ttnFileRequired": false },
  "supplierManual": false,
  "ttnMode": "OWN_TTN",
  "ttnFileRequired": false,
  "crmSupplierTtn": false,
  "deliveryNumber": "20450000000001",
  "ttnFileDownloadUrl": "https://…",
  "recipientName": "Іваненко Іван",
  "recipientPhone": "380501234567",
  "deliveryProvider": "novaposhta",
  "deliveryCity": "Київ",
  "deliveryBranch": "Відділення №1",
  "paymentAmount": "1200.00",
  "prepaymentAmount": "0.00",
  "comment": "…",
  "setupTransportNumber": true,
  "supplierOrderId": null,
  "placedAt": null,
  "attempts": 0,
  "errorMessage": null,
  "failReason": null,
  "dataIssue": null,
  "canceledBy": null,
  "lockedBy": null,
  "lockedAt": null,
  "items": [
    { "id": 7, "name": "Кросівки", "sku": "AB-1", "variant": "42", "quantity": 1, "price": "1200.00", "skipTtn": false, "supplierIssue": null, "supplierPrice": null }
  ]
}
```

- `supplierCharged` / `supplierBalance` - сколько списано с баланса у поставщика за заказ и баланс после (от исполнителя), `screenshotCount` - сколько скриншотов исполнителя по заданию.
- `blockedReason` - почему задание в `NEW` не выдаётся исполнителю (нет поставщика, нет ТТН в CRM, ждём PDF, проблема данных…).
- `ttnMode` - режим **этого** задания: `OWN_TTN` (наша ТТН) или `SUPPLIER_TTN` (ТТН создаёт поставщик).
  У поставщика с режимом `BOTH`: есть ТТН в заявке - `OWN_TTN`, нет - `SUPPLIER_TTN` (поле `crmSupplierTtn` только для справки).
- `dataIssue` - проблема данных заявки (дробное количество, нет/отрицательная цена) - задание исполнителю не выдаётся.

### POST `/orders/claim` - взять задание (исполнитель)

```json
{ "supplierId": 3 }
```

Тело необязательно (`supplierId` - брать только задания этого поставщика).
- `204` - заданий нет.
- `200` - задание + `claimToken` + `plan` (план заполнения сайта, [§9](#9-план-и-шаблон-для-исполнителя)):

```json
{ "id": 42, "taskStatus": "PROCESSING", "claimToken": "6f1c…-uuid", …, "plan": { … } }
```

Задание атомарно переходит в `PROCESSING`; два потока исполнителя никогда не получат одно задание.
**`claimToken` нужно передавать во всех последующих отчётах** - в теле (`"claimToken": "…"`) или заголовком `X-Claim-Token`.

### POST `/orders/:id/heartbeat` (исполнитель)

```json
{ "claimToken": "…", "step": "Корзина → Очистить корзину", "vars": { "cartCount": 5 } }
```

`balance` (необязательно) - баланс кабинета поставщика, если исполнитель прочитал его по ходу работы (число или строка с сайта).
`step` (необязательно, до 200 символов) - где исполнитель сейчас, видно в карточке задания. `vars` (необязательно, до 50 ключей: имя с латинской буквы, до 40 символов из букв, цифр и `_`; значения - строка, число, `true/false` или `null`) -
переменные шаблона с `report: true`; сливаются с уже сохранёнными (`basVars` задания).

Раз в 1-2 мин, пока исполнитель работает с заданием (в т.ч. на этапе маркетплейса) → `{ "ok": true, "lockedUntil": "…" }`.
Без heartbeat дольше `TASK_LOCK_TIMEOUT_MIN` (15 мин): `PROCESSING` → `FAILED` + тикет; `TTN_RECEIVED` → тикет (статус прежний).

### POST `/orders/:id/placement` - результат размещения (исполнитель)

Успех:

```json
{ "success": true, "claimToken": "…", "supplierOrderId": "SUP-12345" }
```

Ошибка:

```json
{ "success": false, "claimToken": "…", "error": "Не удалось войти", "reason": "AUTH_FAILED", "retryable": false, "screenshotKey": "screenshots/…png" }
```

| Поле | |
|---|---|
| `supplierOrderId` | номер заказа у поставщика |
| `supplierId` | если исполнитель оформил у другого поставщика |
| `error` | обязателен при `success: false` |
| `reason` | `AUTH_FAILED`, `SITE_CHANGED`, `PRICE_CHANGED`, `OUT_OF_STOCK`, `PAYMENT_METHOD_MISMATCH`, `CART_MISMATCH` (корзина не совпала с заказом), `OTHER` - попадает в статус заявки в CRM |
| `vars` | переменные исполнителя (как в heartbeat), например `paymentDetails`, `paymentAmount` для оплаты по реквизитам |
| `charged` | сколько списано с баланса у поставщика за заказ (число или строка «-1 250,50 грн», знак не важен) |
| `balance` | баланс кабинета после списания; у поставщика с `trackBalance` обновляет его баланс |
| `retryable` | `true` - временная ошибка, задание вернётся в очередь (до `TASK_MAX_ATTEMPTS` попыток) |
| `screenshotKey` / `screenshotUrl` | скриншот (ключ файла из `POST /files` или http(s)-ссылка) |

Куда переходит задание при успехе:
- ТТН ещё нет (`SUPPLIER_TTN`) → `WAITING_TTN` (ждём `POST /ttn`);
- ТТН есть и стоит «Авто ТТН» → `TTN_RECEIVED` (ждём `POST /marketplace`);
- иначе → `COMPLETED`.

Повтор того же отчёта (тот же `supplierOrderId`) → `200` (идемпотентно). Чужой/старый токен → `409`.

### POST `/orders/:id/unavailable` - нет товара (исполнитель)

```json
{
  "claimToken": "…",
  "items": [
    { "itemId": 7, "reason": "OUT_OF_STOCK" },
    { "sku": "AB-2", "reason": "PRICE_CHANGED", "supplierPrice": 1350, "comment": "было 1200" }
  ],
  "screenshotKey": "screenshots/…png"
}
```

`reason`: `OUT_OF_STOCK` (по умолчанию), `NOT_FOUND`, `PRICE_CHANGED`. Задание → `FAILED`, тикет HIGH + уведомление в Telegram, статус в CRM.

### POST `/orders/:id/ttn` - ТТН поставщика (исполнитель)

```json
{ "claimToken": "…", "deliveryNumber": "20450000000001", "ttnFileKey": "ttn/…pdf", "carrier": "novaposhta" }
```

- `ttnFileUrl` (http(s)) или `ttnFileKey` (файл из `POST /files` / `POST /orders/:id/ttn-file`) - необязательно.
- `carrier`: `novaposhta` | `ukrposhta` | `meest` | `rozetka_delivery` (по умолчанию - из заявки).
- По API-ключу - только из `WAITING_TTN`. Из `PROCESSING` → `409 «Сначала отправьте результат размещения…»`.
- Переход: «Авто ТТН» → `TTN_RECEIVED`, иначе → `COMPLETED`. ТТН записывается в CRM.

### POST `/orders/:id/ttn-file` - загрузить PDF ТТН

`multipart/form-data`: поле `file` (+ необязательно `claimToken` или заголовок `X-Claim-Token`). Ответ - задание.

### POST `/orders/:id/marketplace` - ТТН на маркетплейсе (исполнитель)

```json
{ "success": true, "claimToken": "…" }
```

```json
{ "success": false, "claimToken": "…", "error": "Маркетплейс не принял ТТН", "screenshotKey": "…" }
```

Только из `TTN_RECEIVED`: успех → `COMPLETED`, ошибка → `FAILED` (`MARKETPLACE_FAILED`) + тикет.

### POST `/orders/:id/template-mismatch` - сайт поставщика изменился (исполнитель)

```json
{
  "claimToken": "…",
  "selectorId": 15,
  "formId": 3,
  "popupId": 2,
  "pageType": "CHECKOUT",
  "fieldKey": "ttnNumber",
  "selector": "#ttn",
  "pageUrl": "https://supplier.ua/checkout",
  "message": "Поле не найдено",
  "screenshotKey": "screenshots/…png"
}
```

Обязательно только `message`. `selectorId` / `formId` / `popupId` - из плана (шаг, страница, всплывающее окно).
Создаёт тикет HIGH «Изменился сайт поставщика …» (один открытый на поставщика + селектор). Ответ `201` - тикет.

### PATCH `/orders/:id` - ручное управление (панель)

```json
{
  "taskStatus": "CANCELED",
  "supplierId": 5,
  "supplierAuto": true,
  "deliveryNumber": "20450000000002",
  "ttnMode": "OWN_TTN",
  "ttnFileRequired": true,
  "ttnFileUrl": "https://…/ttn.pdf",
  "skipTtnItemIds": [7],
  "force": false
}
```

Все поля необязательны.

| Поле | |
|---|---|
| `taskStatus` | `NEW` - вернуть в очередь (из `FAILED`, `CANCELED`); `CANCELED` - снять (из `NEW`, `FAILED`, `WAITING_TTN`). Иначе `409` |
| `force` | вернуть в очередь задание, по которому у поставщика **уже есть заказ** (будет второй заказ). **Только ADMIN** (OPERATOR → 403). Без него → `409` |
| `supplierId` | число - назначить вручную (синхронизация больше не меняет поставщика); `null` - отвязать |
| `supplierAuto` | `true` - вернуть выбор поставщика синхронизации (нельзя вместе с числовым `supplierId`) |
| `deliveryNumber` | ТТН (уходит в CRM, PDF скачивается заново) |
| `ttnMode`, `ttnFileRequired` | режим ТТН этого задания: `OWN_TTN` / `SUPPLIER_TTN` |
| `skipTtnItemIds` | позиции, на которые не ставить ТТН |

Поставщика, ТТН, режим ТТН, ссылку на файл и `skipTtnItemIds` нельзя менять, пока задание у исполнителя (`PROCESSING`, `TTN_RECEIVED`) → `409`.

### POST `/orders/:id/manual` (панель)

Все действия требуют `updatedAt` из последнего чтения карточки в формате ISO UTC. Устаревшее состояние возвращает 409. Доступ по ключу исполнителя закрыт.

| action | Дополнительные поля | Доступ |
|---|---|---|
| TASK | `taskStatus` из COMPLETED, FAILED, CANCELED | ADMIN |
| CRM | `crmStatusId` из справочника SalesDrive | ADMIN |
| REFUSAL | `shipment` из BEFORE, AFTER, UNKNOWN. Дополнительно `crmStatusId` с ролью отказа | пользователь панели, при записи в CRM только ADMIN |

В ответе `crmQueued`, `cancellationQueued`, `stopped`. Запись статуса CRM проходит через очередь с проверкой исходного значения и повторным чтением. Запрос отмены может появиться позже, когда отказ подтвердит SalesDrive. Изменение статуса задания не подменяет основной статус CRM.

В ответе списка и карточки доступны `crmStatusName`, `crmRefusal`, `refusalShipment` и `refusalManualBy`. Поле `refusalStage` описывает прежний этап оформления у поставщика. Момент передачи перевозчику учитывается отдельно. В карточке для панели доступны `crmWriteState`, `pendingCrmStatus` и `cancellationState`. См. REFUSALS-RU.md.

### POST `/orders/:id/retry` (панель)

```json
{ "force": false, "confirmNoOrder": false }
```

То же, что `PATCH { "taskStatus": "NEW" }`. `force: true` - только ADMIN.
Задание с `placementUncertain: true` (неизвестно, оформлен ли заказ: исполнитель пропал посреди работы или прислал
`placement {submitted: true}`) без `confirmNoOrder: true` → **409**. `confirmNoOrder` - оператор проверил кабинет поставщика, заказа нет.

Номер ТТН во всех запросах (`/ttn`, `PATCH deliveryNumber`, `decision deliveryNumber`): латиница и цифры, 8-30 символов,
не меньше 8 цифр; пробелы и дефисы убираются. Иначе **400**.

### POST `/orders/:id/ttn-wait` - снова ждать ТТН (панель)

```json
{ "hours": 24 }
```

Только у задания `FAILED` с `failReason: "TTN_TIMEOUT"` (срок ожидания ТТН истёк). Заказ у поставщика уже есть, поэтому
задание не возвращается в очередь оформления: оно снова `WAITING_TTN`, срок - `hours` часов (по умолчанию «Ждать ТТН, часов»
поставщика, если ТТН ищет шаблон или API, иначе `TTN_TIMEOUT_MIN`), первая проверка ТТН - сразу. Тикет «Нет ТТН» закрывается,
в CRM уходит статус «оформлен» (`ON_PLACED`). Иначе - 409. В тексте ошибки истёкшего срока теперь реальный срок
(«не получена за 72 ч»), а не всегда `TTN_TIMEOUT_MIN`.

### POST `/orders/:id/decision` - откуда отправка (панель)

Если `placementUncertain=true`, сначала проверьте кабинет поставщика. Только при отсутствии заказа передайте `confirmNoOrder: true`. Без подтверждения сервис вернёт 409 при выборе склада или поставщика.

Задание в `AWAITING_DECISION`: товар есть на нашем складе (база товаров) и/или покупатель в чёрном списке BlackBox - причины в `decisionReasons`. Решение снимает все причины, кроме `SUPPLIER_CHOICE`.

Причина `SUPPLIER_CHOICE` - товары заявки по базе товаров у разных поставщиков: в `GET /orders/:id` поле
`supplierCandidates: [{"supplierId": 7, "name": "Ниягара", "items": ["Ремінець"]}]` (иначе `null`). Выбор -
`PATCH /orders/:id {"supplierId": 7}` (вся заявка этому поставщику): причина и тикет снимаются, без других причин задание - `NEW`.
`decision` с `SUPPLIER` при невыбранном поставщике оставляет задание ждать выбора; `OWN_STOCK` - снимает и эту причину.

```json
{ "source": "OWN_STOCK", "deliveryNumber": "20450000001234" }
```

| source | Из статусов | Результат |
|---|---|---|
| `SUPPLIER` | `AWAITING_DECISION`, `OWN_STOCK` | `NEW` - задание уходит исполнителю, `fulfillment: SUPPLIER` |
| `OWN_STOCK` | `AWAITING_DECISION`, `NEW`, `FAILED`, `CANCELED` | `OWN_STOCK` - исполнитель не получает; `deliveryNumber` (необязательно) пишется в заявку CRM |

Ответ - задание. 409 - статус не подходит или у поставщика уже есть заказ. Тикет «Товар есть на нашем складе» закрывается.
В задании: `fulfillment`, `decidedBy` (`user:<логин>`), `decidedAt`, `stockCheckedAt`, `stockCheckError`;
в позициях - `baseStatus` (`FOUND`/`NOT_FOUND`/`AMBIGUOUS`), `baseSku`, `baseModel`, `baseName`, `baseProductId`, `ownStockQty`, `baseCandidates`, `baseSupplierId` (supplier_id из базы).

### База товаров - `/product-lookup`

| Метод | Путь | Доступ | Описание |
|---|---|---|---|
| GET | `/product-lookup/status` | user | `{enabled, url, by, stockField, stockRule, intervalSec, lastRunAt, lastSuccessAt, lastError, pending, awaiting, ownStock}` |
| POST | `/product-lookup/test` | user | `{ "q": ["SH-1"] }` → `[{query, searchable, status, sku, ownStock, supplierStock, products[]}]` (`supplierStock` - наличие у поставщика, поле `quantity`); 400 - не настроено, 503 - база недоступна |
| POST | `/product-lookup/run` | ADMIN | проверить ожидающие задания сейчас → `{checked}` |

---

## 8. Работа исполнителя: порядок вызовов

```
POST /orders/claim                      → задание + claimToken + plan
  ↻ POST /orders/:id/heartbeat          раз в 1-2 мин всё время работы
  [нет товара]  POST /orders/:id/unavailable          → FAILED
  [сайт изменился] POST /orders/:id/template-mismatch  (тикет; затем placement с ошибкой)
POST /orders/:id/placement              → WAITING_TTN | TTN_RECEIVED | COMPLETED
POST /orders/:id/ttn                    только если WAITING_TTN (ТТН создаёт поставщик)
POST /orders/:id/marketplace            только если TTN_RECEIVED («Авто ТТН»)
```

- `claimToken` - во всех вызовах после `claim` (тело или `X-Claim-Token`).
  Пока `CLAIM_TOKEN_REQUIRED=false`, отчёт без токена принимается (с предупреждением в логе); после включения - `409`.
- Все отчёты идемпотентны: повтор того же запроса после сетевой ошибки → `200`.
- `409 «Задание взято другим исполнителем или уже закрыто»` - прекратить работу с заданием.
- Файлы: ссылку на PDF ТТН исполнитель получает в задании/плане (`ttnFileDownloadUrl`, `ttn.fileUrl`).
  Скриншоты - `POST /files` (kind `SCREENSHOT`) → ключ в `screenshotKey`.

---

## 9. План и шаблон для исполнителя

`GET /orders/:id/plan` (и поле `plan` в ответе `claim`) - шаблон поставщика, уже применённый к заданию: только страницы и шаги для режима ТТН задания, со значениями.
В плане: `kind` (`ORDER` / `STATUS` / `TTN`), `supplierOrderId`, `comment` (с учётом вариантов комментария поставщика) и
`commentVariant: { number, of, pending }` - какой вариант (с 1); `pending: true` - ещё не закреплён (закрепится при выдаче).

```json
{
  "orderId": 42,
  "crmId": "1001",
  "supplier": { "id": 3, "name": "Фортуна", … },
  "ttnMode": "OWN_TTN",
  "ttnFileRequired": false,
  "ttnPolicy": "по нашей ТТН (только номер)",
  "template": { "id": 9, "name": "Шаблон Фортуна", "version": 4, "appliesTo": "OWN_TTN" },
  "comment": "Заказ 1001, НП Київ Відділення №1",
  "search": {
    "startUrl": "https://supplier.ua/catalog",
    "items": [{ "itemId": 7, "name": "Кросівки", "sku": "AB-1", "variant": "42", "quantity": 2, "price": "1250.00", "total": "2500.00", "query": "AB-1", "url": null }]
  },
  "pages": [
    {
      "formId": 1, "name": "Вход", "pageType": "LOGIN", "perItem": false, "url": "https://supplier.ua/login",
      "steps": [
        { "id": 10, "name": "Логин", "action": "FILL", "selectorType": "CSS", "selector": "#login", "value": "user@shop.ua", "required": true, "waitAfterMs": 0, "timeoutMs": 10000, "fieldKey": null, "options": null }
      ]
    },
    {
      "formId": 2, "name": "Товар", "pageType": "PRODUCT", "perItem": true,
      "items": [{ "itemId": 7, "name": "Кросівки", "quantity": 2, "price": "1250.00", "skipTtn": false, "search": { "query": "AB-1", "url": null }, "url": null, "steps": [ … ] }]
    },
    {
      "formId": 3, "name": "Оформление", "pageType": "CHECKOUT", "perItem": false, "url": null,
      "steps": [
        { "id": 30, "name": "Фамилия", "action": "FILL", "selector": "#last-name", "value": "Петренко", … },
        { "id": 31, "name": "Количество", "action": "FILL", "selector": "tr:nth-child(1) .qty", "value": "2", "itemId": 7, "itemIndex": 1, … },
        { "id": 32, "name": "Цена продажи", "action": "FILL", "selector": "tr:nth-child(1) .price", "value": "1250", "itemId": 7, "itemIndex": 1, … },
        { "id": 33, "name": "Оформить", "action": "CLICK", "selector": "#submit", "value": null, … }
      ]
    }
  ],
  "popups": [
    { "id": 2, "name": "Баннер акции", "selectorType": "CSS", "selector": "div.promo-modal", "closeSelector": "div.promo-modal .close", "closeKey": null, "pageTypes": [], "appearTimeoutMs": 3000, "waitAfterMs": 300 }
  ],
  "warnings": [],
  "ok": true
}
```

- `pages[].perItem: true` - страница повторяется для каждого товара (`items[]`): страница товара (`PRODUCT`), поиск и любая страница с товаром в URL.
- **Корзина и оформление (`CART`, `CHECKOUT`)** - одна страница на заказ (`perItem: false`): шаги по товарам (количество, цена продажи…)
  идут в `steps` подряд по каждой позиции и помечены `itemId` / `itemIndex` (1, 2, 3…); номер строки уже подставлен в `selector`
  (`tr:nth-child({{item.index}})` → `tr:nth-child(2)`). Выполнять шаги по порядку, как обычно.
- Количество и цена продажи каждой позиции есть и в `search.items[]` (`quantity`, `price` за 1 шт., `total`), и в `items[]` страниц товара.
- Действия шагов: `FILL`, `SELECT`, `CLICK`, `UPLOAD` (`value` - ссылка на PDF), `CHECK`, `WAIT_FOR`, `READ` (прочитать: `fieldKey` = `supplierOrderId` / `ttnNumber` и/или `options.var`), `COUNT`, блоки `REPEAT`, `IF`, `FOR_EACH_ITEM` и сверка `VERIFY_CART` (см. ниже «Поля плана для блоков»).
- Логин/пароль поставщика подставляются только для ключа с `suppliers:credentials` (иначе - предупреждение в `warnings`).
- **Всплывающие окна `popups`:** после открытия страницы ждать окна этой страницы (`pageTypes` пусто - любая страница) до `appearTimeoutMs`
  (0 - только проверить, видно ли сейчас; ждать все окна одновременно, опрос каждые 200-500 мс; не появилось - не ошибка).
  Перед повтором неудавшегося шага - проверить без ожидания. Видимое закрыть кликом по `closeSelector` или клавишей `closeKey`, подождать `waitAfterMs`, повторить шаг.
  Не закрылось → `template-mismatch` с `popupId`.
- `ok: false` - в `warnings` перечислено, чего не хватает (пустое обязательное поле и т.п.).

### Поля плана для блоков

```json
{
  "delivery": { "method": "Нова пошта", "methodId": 9, "groups": ["np"] },
  "payment": { "method": "Накладений платіж", "methodId": 2, "groups": ["cod"] },
  "supplierPayment": { "mode": "REQUISITES", "note": "ФОП Іваненко, оплата протягом дня" },
  "cart": [{ "itemId": 7, "sku": "Jam331", "name": "Кросівки", "variant": "42", "quantity": 2 }]
}
```

- `item.sku`, `cart[].sku`, `search.items[].sku` - **без приставки поставщика** (`skuSuffix`): «Jam331 (OD)» → «Jam331».
- У каждого шага есть `screenshot`: `NONE` | `BEFORE` | `AFTER` | `BOTH` - сделать скриншот до / после шага.
- Пауза и повторы у каждого шага: `waitBeforeMs` (пауза перед шагом), `attempts` (сколько раз пробовать, по умолчанию 1),
  `retryDelayMs` (пауза между попытками), `options.expect` (проверка успеха). Порядок выполнения - `RUNNER.md`, раздел 7.2a.
  У блоков `waitBeforeMs` / `waitAfterMs` - пауза один раз до и после всего блока (`RUNNER.md`, раздел 8).
- `{{vars.имя}}` в `value`, `selector`, `options.times` сервис оставляет как есть - подставляет исполнитель.

| Шаг в плане | Что пришло | Что делает исполнитель |
|---|---|---|
| `COUNT` | `selector`, `options.var`, `options.report` | число элементов → переменная |
| `READ` | `fieldKey?`, `options.var?` | текст → в отчёт (`fieldKey`) и/или переменную |
| `REPEAT` | `options {mode, times, check, maxIterations, failOnLimit}`, `steps[]` | `TIMES` - `times` раз; `WHILE` - пока `check` верна (проверка до прохода); `UNTIL` - пока `check` не станет верной (после прохода); не больше `maxIterations`; лимит при `failOnLimit: true` - ошибка шага |
| `IF` | `options.check`, `steps[]` | `check` верна - выполнить `steps`. Условие `when` сервис уже проверил: такие блоки раскрыты или удалены |
| `FOR_EACH_ITEM` | `selector` (строки корзины), `options {match, matchSelector}`, `items[] {itemId, index, sku, name, variant, quantity, price, steps[]}` | для каждого товара найти его строку (`SKU` / `NAME` - по тексту `matchSelector` внутри строки, `INDEX` - по номеру) и выполнить его `steps` внутри строки |
| `VERIFY_CART` | `selector`, `options {matchBy, skuSelector, nameSelector, qtySelector, checkQuantity, failOnExtra}`, `expected[]` | прочитать корзину; нет товара, лишний товар (`failOnExtra`) или другое количество (`checkQuantity`) → `placement {success:false, reason:"CART_MISMATCH"}` |

`check`: `{ "type": "EXISTS" | "NOT_EXISTS" | "COUNT" | "VAR", "selectorType", "selector", "var", "op": "eq|ne|gt|gte|lt|lte|contains", "value", "waitMs" }`.
`waitMs` (по умолчанию 0, до 120000) - ждать, пока условие станет верным; 0 - проверить сразу.
`EXISTS`/`NOT_EXISTS` - есть ли видимый элемент; `COUNT` - число элементов `op value`; `VAR` - переменная `op value`.

---

## 10. Поставщики - `/suppliers`

| Метод | Путь | Доступ | Описание |
|---|---|---|---|
| GET | `/suppliers?status=&ttnMode=&search=` | scope:suppliers:read | список |
| GET | `/suppliers/:id` | scope:suppliers:read | поставщик |
| POST | `/suppliers` | ADMIN | создать |
| PATCH | `/suppliers/:id` | ADMIN | изменить |
| PUT | `/suppliers/:id/credentials` | ADMIN | сохранить логин/пароль кабинета `{ "login": "…", "password": "…" }` (шифруются; cookies сбрасываются) |
| DELETE | `/suppliers/:id/credentials` | ADMIN | удалить доступы |
| GET | `/suppliers/:id/credentials` | ADMIN / scope:suppliers:credentials | расшифрованные логин, пароль, cookies |
| PUT | `/suppliers/:id/cookies` | ADMIN / scope:suppliers:credentials | сохранить cookies сессии `{ "cookies": <любой JSON до 256 КБ> }` |
| DELETE | `/suppliers/:id/cookies` | ADMIN / scope:suppliers:credentials | удалить cookies |
| PUT | `/suppliers/:id/balance` | ADMIN / scope:orders:write | `{ "balance": 12000 }` или `"12 000,00 грн"` - баланс кабинета вне задания (нужен `trackBalance`, иначе **409**) |
| POST | `/suppliers/:id/pause` | ADMIN | `{ "reason"?: "…" }` - остановить выдачу заданий поставщика (задания ждут в очереди) |
| POST | `/suppliers/:id/resume` | ADMIN | возобновить выдачу, обнулить серию ошибок (`failStreak`) |
| GET | `/suppliers/:id/statuses` | scope:suppliers:read | статусы заказа на сайте поставщика: `name, crmStatusId, isCancel, isFinal, seenCount, lastSeenAt, ordersNow` |
| POST | `/suppliers/:id/statuses` | ADMIN | добавить статус `{ name, crmStatusId?, isCancel?, isFinal? }`; такой же (без регистра и пробелов) - **409** |
| PATCH / DELETE | `/suppliers/:id/statuses/:statusId` | ADMIN | `{ name?, code?, crmStatusId?, isCancel?, isFinal? }` / удалить |
| GET | `/suppliers/:id/statuses/known` | scope:suppliers:read | статусы, которые бывают в API поставщика `[{ code, label, isCancel?, isFinal? }]` |
| POST | `/suppliers/:id/statuses/import` | ADMIN | добавить все известные статусы API, которых ещё нет → `{ added }` |

Статус поставщика: `code` - значение, как его отдаёт API или сайт (по нему статус узнаётся, `key` = нормализованный `code`),
`name` - название для людей (переименование не меняет сопоставление). `POST /suppliers/:id/statuses` принимает `{ name, code? }`
(без `code` - как `name`). У задания `supplierStatus` - название, `supplierStatusCode` - ключ статуса.
| GET | `/suppliers/api-adapters` | scope:suppliers:read | поддерживаемые API поставщиков `[{ key, label, maxBatch }]` (сейчас `opt-drop`) |
| PUT / DELETE | `/suppliers/:id/api-token` | ADMIN | токен API `{ "token": "…" }` (шифруется, в карточке только `hasApiToken`) / удалить (выключает `apiMonitor`) |
| POST | `/suppliers/:id/api/test` | ADMIN | проверить подключение → `{ ok, sampleId?, sample?: { status, ttn }, notFound?, error? }` |
| POST | `/suppliers/:id/api/check` | ADMIN | проверить статус и ТТН заказов через API сейчас → `{ checked, ttn, statusChanged, canceled, notFound, badIds, error? }` |

Поля поставщика для API: `apiProvider` (ключ адаптера или `null`), `apiMonitor` (проверять статус и ТТН через API),
`hasApiToken`, `apiLastOkAt`, `apiLastError`, `apiLastErrorAt`. При `apiMonitor` проверки этого поставщика делает сервис,
`/checks/claim` их не выдаёт.

### Проверки у поставщика - `/checks` (исполнитель)

Мониторинг заказа после оформления по шаблонам вида `STATUS` (статус) и `TTN` (ТТН поставщика). Проверка не меняет статус
задания, у неё свой токен `checkToken`. Порядок выполнения - `RUNNER.md`, раздел 10a.

| Метод | Путь | Доступ | Описание |
|---|---|---|---|
| POST | `/checks/claim` | scope:orders:write | `{ "supplierId"?: 3, "kind"?: "STATUS" \| "TTN" }` → `{ checkId, orderId, crmId, kind, checkToken, order, plan }` или **204** |
| POST | `/checks/:id/result` | scope:orders:write | `{ checkToken, success, fields?: { supplierStatus?, ttnNumber?, carrier? }, error?, screenshotKey? }` → `{ orderId, kind, applied }` |

- Когда выдаётся: `TTN` - задание в `WAITING_TTN`, раз в `ttnCheckIntervalMin`; `STATUS` - заказ размещён (`WAITING_TTN`,
  `TTN_RECEIVED`, `COMPLETED`), раз в `statusCheckIntervalMin` в течение `statusCheckDays`, пока статус не `isFinal`/`isCancel`.
  Нужны активный шаблон вида и `supplierOrderId`. Сначала выдаются проверки ТТН.
- `applied`: `ttn` - ТТН поставлена в задание (как `POST /orders/:id/ttn`); `status` - статус сменился; `crm-status` - статус
  отправлен в CRM; `canceled` - поставщик отменил заказ (тикет HIGH, `supplierCanceledAt`).
- Чужой или устаревший `checkToken` - **409**. `success: false` - тикет MEDIUM (один на поставщика и вид проверки).


### Аналитика - `/analytics`

Только для пользователей панели (в списке обзвона телефоны и ФИО покупателей).

| Метод | Путь | Доступ | Описание |
|---|---|---|---|
| GET | `/analytics/summary` | user | `?from=…&to=…&tz=Europe/Kyiv&supplierId=` → `{period, outcomeTracking{enabled, intervalSec, deliveredConfigured, returnedConfigured, lastRunAt, lastError}, totals{received, placed, ownStock, sent, inTransit, delivered, returned, amountDelivered, noStock, priceChanged, failed, canceled, inQueue, awaitingDecision, waitingTtn, buyerFlagged, refused, amountReceived, amountShipped, amountNoStock, avgPlaceMinutes}, byDay[{day, received, shipped, noStock, failedOther}], bySupplier[…], topMissing[{sku, name, orders, quantity}], calls{byStatus, openTotal}}`. Период - по дате поступления заказа, не больше 400 дней; 400 - неверный период или часовой пояс |
| GET | `/analytics/calls` | user | `?callStatus=TO_CALL,NO_ANSWER&reason=OUT_OF_STOCK\|NO_STOCK\|PRICE_CHANGED\|MANUAL&q=&supplierId=&from=&to=&all=1&page=&limit=` → `{items[{id, originalId, taskStatus, callReason, callStatus, callNote, callMarkedAt, callUpdatedAt, callUpdatedBy, paymentAmount, supplier, buyerName, phone, items[{name, variant, quantity, sku, missing, ownStockQty, supplierStockQty}]}], total, page, limit}`. Без `from`/`to` - все пометки |
| GET | `/analytics/calls.csv` | user | те же фильтры, CSV (`;`, UTF-8 с BOM) |

Обзвон по заданию: `PATCH /orders/:id/call` (user) `{ "callStatus": "WAIT", "callNote": "подождёт до пятницы" }`;
`callStatus`: `TO_CALL`, `NO_ANSWER`, `WAIT`, `INFORMED`, `CANCELED`, `DONE` или `null` (убрать из обзвона). Ответ - задание.
Поля задания: `callReason`, `callStatus`, `callNote`, `callMarkedAt`, `callUpdatedAt`, `callUpdatedBy`, `outcome` (`DELIVERED` - забрал, `RETURNED` - возврат), `outcomeAt`.
Роли статусов CRM для исхода: `DELIVERED`, `RETURNED` (справочник `crmStatuses`); настройки опроса - группа `outcomeTracking`.

### BlackBox - `/blackbox`

Проверка покупателя по чёрному списку blackbox.net.ua. Включается `BLACKBOX_API_KEY`.

| Метод | Путь | Доступ | Описание |
|---|---|---|---|
| GET | `/blackbox/status` | user | `{configured, enabled, settings: {…группа blackbox…}, intervalSec, pending, flagged30d, awaitingDecision, queriesLeft, requests, cacheHits, lastRunAt, lastSuccessAt, lastError, lastChecked, lastFlagged, consecutiveFailures}` |
| POST | `/blackbox/test` | ADMIN | `{ "phone": "050 123 45 67", "useCache": true }` → `{phone, cached, found, names[], tracks[{date, city, warehouse, type, cost, comment}], totalCost, tracksCount, recentTracks, recentCost, risk, flagged, queriesLeft}`; 400 - не настроено / не украинский номер / ошибка BlackBox |
| POST | `/blackbox/run` | ADMIN | проверить ожидающие задания сейчас → `{checked}` |
| GET | `/blackbox/reports/draft/:orderId` | user | черновик отзыва из заказа: `{orderId, originalId, phone, ttn, lastName, firstName, typeTrack: 1\|4\|null, providerWarning, deliveryProvider, city, date, cost, comment, reports[]}` |
| POST | `/blackbox/reports` | user | отзыв о покупателе в BlackBox (API v2, `method=add`): `{orderId?, phone, ttn, lastName, firstName?, typeTrack: 1 (Нова пошта) \| 4 (Delivery), comment?, city?, date? "ДД.ММ.ГГГГ", cost?}` → 201 `{id, orderId, originalId, ttn, typeTrack, cost, phone, lastName, firstName, comment, city, date, createdBy, createdAt, queriesLeft}`; 400 - поля или ошибка BlackBox 151/153/154; 409 - эта ТТН уже отправлена нами или уже в базе BlackBox (152) |
| GET | `/blackbox/reports` | user | `?orderId=&limit=50` - отправленные отзывы (те же поля) |

Поля задания: `decisionReasons` (`OWN_STOCK`, `BUYER_RISK`, `SUPPLIER_CHOICE`), `buyerCheckedAt`, `buyerCheckAttempts`, `buyerCheckNextAt`, `buyerCheckError`,
`buyerRisk` (`CLEAN` / `NOTICE` - ниже порога / `FLAGGED` / `SKIPPED` / `null` - не проверялся), `buyerReport` - `{phones[{role, phone, found, names, tracks, totalCost, cached, checkedAt}], tracks, totalCost, allTracks, rule{holdMinTracks, holdMinLoss, lookbackMonths, action}, skipReason?}`
только в `GET /orders/:id` и `/orders/crm/:crmId` для пользователя панели (и в ответах действий панели над заданием), иначе `null`.

### POST / PATCH `/suppliers`

```json
{
  "name": "Фортуна",
  "code": "MLF",
  "ttnMode": "BOTH",
  "ttnFileRequired": false,
  "siteUrl": "https://supplier.ua",
  "loginUrl": "https://supplier.ua/login",
  "skuSuffix": "(OD)",
  "lookupSupplierId": 1,
  "paymentMode": "REQUISITES",
  "paymentNote": "ФОП Іваненко, IBAN в кабінеті",
  "trackBalance": true,
  "commentVariants": ["Заказ {{order.crmId}}", "Замовлення {{order.crmId}}"],
  "commentRotate": true,
  "failStreakLimit": 3,
  "statusCheckIntervalMin": 60,
  "statusCheckDays": 14,
  "ttnCheckIntervalMin": 30,
  "ttnWaitHours": 72,
  "status": true
}
```

| Поле | |
|---|---|
| `ttnMode` | `SUPPLIER_TTN` - ТТН создаёт поставщик; `OWN_TTN` - по нашей ТТН; `BOTH` - оба варианта: есть ТТН в заявке - по нашей ТТН, нет - ТТН поставщика |
| `ttnFileRequired` | при отправке по нашей ТТН поставщику нужен PDF (иначе только номер) |
| `skuSuffix` | приставка артикула, которой нет на сайте поставщика (несколько - через запятую); убирается из `item.sku`, если отделена пробелом в конце |
| `lookupSupplierId` | ID поставщика в базе товаров (`supplier_id` товара) или `null`; уникален - занятый ID **409**. При подключённой базе поставщик задания назначается по нему. Смена ID - задания без поставщика и ждущие выбора проверяются по базе заново |
| `paymentMode` | оплата поставщику: `NONE` (не платим при заказе), `BALANCE` (с баланса), `REQUISITES` (по реквизитам - после размещения тикет «Оплатить поставщику») |
| `paymentNote` | заметка к оплате (до 2000 символов), попадает в тикет и в план (`supplierPayment.note`) |
| `trackBalance` | вести баланс кабинета: исполнитель присылает баланс и списания, в списке поставщиков - `balance`, `balanceAt`, `charged30d {amount, orders}` |
| `commentVariants`, `commentRotate` | варианты комментария поставщику (до 30, со `{{источниками}}`; неизвестная переменная - **400**); при `commentRotate: true` чередуются по кругу вместо комментария шаблона, вариант закрепляется за заданием при первой выдаче |
| `failStreakLimit` | 1-100 или `null` (выключено): после стольких ошибок оформления подряд выдача заданий останавливается (`pausedAt`, `pauseReason`, тикет HIGH). Не считаются `OUT_OF_STOCK`, `PRICE_CHANGED`; успех обнуляет `failStreak` |
| `statusCheckIntervalMin`, `statusCheckDays` | проверка статуса у поставщика: интервал (5-1440 мин) и сколько дней после размещения (1-90) |
| `ttnCheckIntervalMin`, `ttnWaitHours` | поиск ТТН поставщика: интервал (5-1440 мин) и сколько ждать ТТН (1-720 ч) - только если есть шаблон «Ожидание ТТН», иначе `TTN_TIMEOUT_MIN` |
| `status` | `false` - поставщик выключен |

В ответе - `ttnPolicy` (режим словами), `hasCredentials`, `hasCookies`, `balance`, `balanceAt`. Смена режима применяется к заданиям поставщика в очереди (`NEW`).

---

## 11. Шаблоны поставщиков

| Метод | Путь | Доступ | Описание |
|---|---|---|---|
| GET | `/templates/meta` | scope:suppliers:read | справочники конструктора: типы страниц, действия, условия, источники значений, форматы телефона, клавиши закрытия окон |
| GET | `/suppliers/:id/template/variants` | scope:suppliers:read | обзор вариантов: какие шаблоны есть, какой получит исполнитель в каждом варианте отправки, `warnings`; `monitors` - шаблоны мониторинга (`kind`, `template`, `warnings`) |
| GET | `/suppliers/:id/template?appliesTo=&kind=` | scope:suppliers:read | активный шаблон варианта (по умолчанию `ALWAYS`) + `warnings` для него; `kind=STATUS` / `TTN` - шаблон мониторинга |
| PUT | `/suppliers/:id/template` | ADMIN | сохранить шаблон варианта (`appliesTo` в теле) целиком → новая версия этого варианта |
| DELETE | `/suppliers/:id/template/variants/:appliesTo` | ADMIN | отключить вариант (версии остаются; задания пойдут по универсальному) |
| GET | `/suppliers/:id/template/versions?appliesTo=` | scope:suppliers:read | история версий (всех вариантов или одного) |
| GET | `/suppliers/:id/template/versions/:templateId` | scope:suppliers:read | версия |
| POST | `/suppliers/:id/template/versions/:templateId/activate` | ADMIN | откат на версию (в пределах её варианта) |
| DELETE | `/suppliers/:id/template/versions/:templateId` | ADMIN | удалить версию со страницами и шагами; активную нельзя - **409** |
| POST | `/suppliers/:id/template/versions/delete` | ADMIN | `{ "ids": [12, 13] }` - удалить выбранные; активные пропускаются → `{ deleted, skippedActive, notFound }` |
| POST | `/suppliers/:id/template/versions/cleanup` | ADMIN | `{ "keepLast": 3, "appliesTo": "OWN_TTN" }` - оставить активную и N последних неактивных (во всех вариантах, если без `appliesTo`) → `{ deleted }` |

**Варианты шаблонов (`appliesTo`).** У поставщика может быть несколько сценариев оформления - например, «по нашей ТТН»
и «без ТТН, ждём ТТН поставщика». Каждый - отдельный шаблон со своей историей версий:
`ALWAYS` (универсальный, запасной), `OWN_TTN`, `OWN_TTN_FILE`, `SUPPLIER_TTN`.
Для задания берётся самый точный активный: `OWN_TTN_FILE → OWN_TTN → ALWAYS` или `SUPPLIER_TTN → ALWAYS`.

### GET `/suppliers/:id/template/variants`

```json
{
  "ttnMode": "BOTH",
  "ttnFileRequired": false,
  "variants": [
    { "appliesTo": "ALWAYS", "label": "Универсальный", "template": null, "usedFor": [] },
    { "appliesTo": "OWN_TTN", "label": "По нашей ТТН", "template": { "id": 12, "name": "…", "version": 3, "createdAt": "…" }, "usedFor": ["по нашей ТТН"] },
    { "appliesTo": "OWN_TTN_FILE", "label": "По нашей ТТН + PDF", "template": null, "usedFor": [] },
    { "appliesTo": "SUPPLIER_TTN", "label": "ТТН поставщика", "template": null, "usedFor": [] }
  ],
  "coverage": [
    { "mode": "OWN_TTN", "fileRequired": false, "label": "по нашей ТТН", "template": { "id": 12, "name": "…", "version": 3, "appliesTo": "OWN_TTN" } },
    { "mode": "SUPPLIER_TTN", "fileRequired": false, "label": "ТТН поставщика", "template": null }
  ],
  "warnings": ["Нет шаблона для варианта «ТТН поставщика»: создайте шаблон «ТТН поставщика» или универсальный"]
}
```

### PUT `/suppliers/:id/template`

`kind`: `ORDER` (по умолчанию) - оформление заказа; `STATUS` / `TTN` - шаблон мониторинга (у них `appliesTo` только `ALWAYS`,
иначе **400**). Шаблон мониторинга должен прочитать поле `READ fieldKey supplierStatus` / `ttnNumber` и найти заказ по
`{{order.supplierOrderId}}` - без этого в ответе `warnings`.

```json
{
  "appliesTo": "OWN_TTN",
  "name": "Шаблон Фортуна",
  "commentTemplate": "Заказ {{order.crmId}}, НП {{delivery.city}} {{delivery.branch}}",
  "searchStartUrl": "https://supplier.ua/catalog",
  "searchUrlTemplate": "https://supplier.ua/search?q={{search.query}}",
  "searchQueryTemplate": "{{item.sku}}",
  "forms": [
    {
      "name": "Оформление заказа",
      "pageType": "CHECKOUT",
      "urlPattern": "https://supplier.ua/checkout",
      "condition": "ALWAYS",
      "steps": [
        { "name": "Своя ТТН", "action": "CLICK", "selector": "#own-ttn", "condition": "OWN_TTN" },
        { "name": "Номер ТТН", "action": "FILL", "selector": "#ttn", "valueSource": "ttn.number", "condition": "OWN_TTN" },
        { "name": "PDF ТТН", "action": "UPLOAD", "selector": "input[type=file]", "valueSource": "ttn.fileUrl", "condition": "OWN_TTN_FILE" },
        { "name": "Доставка поставщиком", "action": "CLICK", "selector": "#sup-ttn", "condition": "SUPPLIER_TTN" },
        { "name": "Фамилия", "action": "FILL", "selector": "#last", "valueSource": "recipient.lastName", "condition": "SUPPLIER_TTN" },
        { "name": "Телефон", "action": "FILL", "selector": "#phone", "valueSource": "recipient.phone", "options": { "format": "local" } },
        { "name": "Комментарий", "action": "FILL", "selector": "#comment", "valueSource": "supplier.comment", "required": false },
        { "name": "Оформить", "action": "CLICK", "selector": "button.submit", "waitAfterMs": 2000 }
      ]
    },
    {
      "name": "Заказ оформлен",
      "pageType": "SUCCESS",
      "steps": [{ "name": "Номер заказа", "action": "READ", "selector": ".order-number", "fieldKey": "supplierOrderId" }]
    }
  ],
  "popups": [
    { "name": "Баннер акции", "selector": "div.promo-modal", "closeSelector": "div.promo-modal .close" },
    { "name": "Подписка", "selectorType": "XPATH", "selector": "//div[@id='sub']", "closeKey": "Escape", "pageTypes": ["CART", "CHECKOUT"] }
  ]
}
```

**Страница (`forms[]`):** `name`, `pageType` (`LOGIN`, `SEARCH`, `PRODUCT`, `CART`, `CHECKOUT`, `SUCCESS`, `TTN`, `OTHER`), `urlPattern` (может содержать `{{переменные}}`), `condition`, `description`, `steps[]` (до 200).

**Шаг (`steps[]`):**

| Поле | По умолчанию | |
|---|---|---|
| `name` | - | обязательно |
| `action` | - | `FILL`, `SELECT`, `CLICK`, `UPLOAD`, `CHECK`, `WAIT_FOR`, `READ`, `COUNT`, `VERIFY_CART`; блоки `REPEAT`, `IF`, `FOR_EACH_ITEM` |
| `selectorType` | `CSS` | `CSS` / `XPATH` |
| `selector` | - | обязательно (у `REPEAT` / `IF` - не нужен; у `FOR_EACH_ITEM` - строки товаров, необязательно) |
| `valueSource` | - | источник значения из задания (список - `GET /templates/meta`) |
| `value` | - | константа или шаблон `Заказ {{order.crmId}}` |
| `fieldKey` | - | для `READ`: `supplierOrderId` / `ttnNumber` |
| `screenshot` | `NONE` | `BEFORE`, `AFTER`, `BOTH` - скриншот до / после шага |
| `steps` | - | вложенные шаги (до 100), только у блоков; вложенность - до 4 уровней |
| `options` | - | `{ "format": "local" \| "plus" \| "international" }` для телефона; `{ "map": { "novaposhta": "1" } }` для `SELECT` |
| `condition` | `ALWAYS` | `ALWAYS`, `OWN_TTN`, `OWN_TTN_FILE`, `SUPPLIER_TTN` |
| `required` | `true` | |
| `waitAfterMs` | `0` | пауза после шага (у блока - один раз после всего блока) |
| `timeoutMs` | `10000` | ожидание элемента (в каждой попытке) |
| `waitBeforeMs` | `0` | пауза перед шагом (у блока - один раз перед всем блоком), до 120000 |
| `attempts` | `1` | сколько раз пробовать выполнить шаг, 1-20 (у блоков - только 1) |
| `retryDelayMs` | `1000` | пауза между попытками, до 60000 |

`options.expect` (у любого действия, кроме блоков) - проверка успеха шага в формате `check` (см. [§9](#9-план-и-шаблон-для-исполнителя)):
после действия исполнитель ждёт до `expect.waitMs`, пока она станет верной; не стала - попытка не удалась, следующая через `retryDelayMs`.
Пример: `{"action": "CLICK", "selector": "button.buy", "attempts": 3, "retryDelayMs": 2000, "options": {"expect": {"type": "EXISTS", "selector": ".cart-count", "waitMs": 5000}}}`.

Для `FILL`/`SELECT`/`UPLOAD` нужен `valueSource` или `value`; `UPLOAD` - с `ttn.fileUrl`; `READ` - с `fieldKey` или `options.var`.

**`options` новых действий** (проверяются при сохранении, ошибка - 400):
`COUNT {var, report?}`; `READ {var?, report?}`;
`REPEAT {mode: TIMES|WHILE|UNTIL, times?: число | "{{vars.x}}", check?, maxIterations: 20, failOnLimit: true}` (`TIMES` - нужен `times`, иначе - `check`);
`IF {when?, check?}` (хотя бы одно); `FOR_EACH_ITEM {match: SKU|NAME|INDEX, matchSelector?}`;
`VERIFY_CART {matchBy: SKU|NAME, skuSelector?, nameSelector?, qtySelector?, checkQuantity: false, failOnExtra: true}`.
`when` и `check` - см. [§9](#9-план-и-шаблон-для-исполнителя). В ответе `GET` шаблона шаги приходят деревом (`steps` внутри блоков).

**Источники значений:** `recipient.fullName`, `recipient.lastName`, `recipient.firstName`, `recipient.middleName`, `recipient.phone`, `recipient.phoneLocal` (0…), `recipient.phoneIntl` (380…), `date.today` (ГГГГ-ММ-ДД по Киеву),
`delivery.provider`, `delivery.city`, `delivery.branch`, `delivery.address`, `ttn.number`, `ttn.fileUrl`,
`order.crmId`, `order.taskId`, `order.comment`, `order.paymentAmount`, `order.prepaymentAmount`, `order.codAmount`, `supplier.comment`,
`item.index`, `item.name`, `item.sku`, `item.model`, `item.variant`, `item.quantity`, `item.price`, `item.total`, `item.basePrice`, `item.discount`, `search.query`, `search.url`,
`credentials.login`, `credentials.password`. Полный список с подсказками - `GET /templates/meta`.

**Цена продажи и количество.** Цены - со скидкой из заявки CRM: `item.total` - сумма позиции со скидкой (как «Сумма со скидкой» в SalesDrive:
цена × количество − скидка; скидка суммой - на всю позицию, процентом - от суммы позиции, отрицательная - наценка), `item.price` - `item.total` / количество,
`item.basePrice` - цена за 1 шт. без скидки, `item.discount` - скидка на позицию в деньгах.
Для ТТН поставщика их нужно вводить на сайте поставщика: без цены он не знает сумму наложенного платежа - шаблон без `item.price`/`item.total`
получает предупреждение (как и любой шаблон без `item.quantity`).
Деньги (`item.price`, `item.total`, `item.basePrice`, `item.discount`, `order.paymentAmount`, `order.prepaymentAmount`, `order.codAmount`) - по умолчанию `1250.00`;
`options.round`: `up` / `down` / `nearest` - до целой гривны в большую / меньшую сторону / по правилам; `options.trimZeros: true` - без «.00» в конце
(«11497.00» → «11497», «670.65» не меняется). Работают вместе с `format`; у не-денежного источника - ошибка сохранения.
`options.format`: `int` → `1250` (округление), `comma` → `1250,00`.
В `selector` тоже можно писать `{{переменные}}` - например, `tr:nth-child({{item.index}}) input.price` для строки товара в таблице оформления.

**Всплывающее окно (`popups[]`, до 30):** `name`, `selectorType` (`CSS`), `selector` (само окно), `closeSelector` (кнопка) **или** `closeKey` (`Escape`…),
`pageTypes` (`[]` - на любой странице), `appearTimeoutMs` (`0`, до 60000 - сколько ждать появления окна после открытия страницы),
`waitAfterMs` (`300`, пауза после закрытия), `description`.

**`appliesTo`** - вариант шаблона (`ALWAYS` по умолчанию; см. выше). Версия создаётся в пределах варианта, другие варианты не трогаются.

**Ответ:** `{ "appliesTo": "OWN_TTN", "template": {…, "appliesTo", "forms": [...], "popups": [...]}, "warnings": [...] }`.
Если шаблон сейчас не используется (у поставщика нет такого варианта отправки или для всех вариантов есть более точные) - предупреждение «не используется».
Неизвестные `{{переменные}}` → `400`. Предупреждения (сохранять можно) - чего не хватает под режим ТТН поставщика;
для поставщика `BOTH` шаблон проверяется для обоих вариантов (`[по нашей ТТН] …`, `[ТТН поставщика] …`).

---

## 12. Тикеты - `/tickets`

| Метод | Путь | Доступ | Описание |
|---|---|---|---|
| GET | `/tickets?status=&severity=&source=&orderId=&crmId=&hasOrder=&supplierId=&kind=&search=&createdFrom=&createdTo=&page=&limit=` | scope:tickets:read | список с фильтрами (ниже) |
| GET | `/tickets/kinds` | scope:tickets:read | типы тикетов для фильтра `kind`: `[{ key, label }]` |
| GET | `/tickets/:id` | scope:tickets:read | тикет со скриншотами (свежие ссылки) |
| POST | `/tickets` | scope:tickets:write | создать |
| POST | `/tickets/bulk` | user / ADMIN | От 1 до 100 ID. Смена статуса `{"action":"STATUS","status":"CLOSE","ids":[1,2]}`. Удаление только для ADMIN `{"action":"DELETE","ids":[1,2]}`. Ответ `{"count":2}` |
| DELETE | `/tickets/:id` | ADMIN | удаляет тикет вместе с привязками его вложений. Задание и файлы остаются. Ответ 204 |
| PATCH | `/tickets/:id` | user | `{ "status": "OPEN" \| "PROCESSING" \| "CLOSE" }` |
| POST | `/tickets/:id/screenshots` | scope:tickets:write + files:write | загрузить скриншоты: multipart, поле `files` (до 10) |

Фильтры списка (все необязательны, сочетаются через «И»):
- `status`, `severity` - одно значение или несколько через запятую: `status=OPEN,PROCESSING`, `severity=HIGH,CRITICAL`;
- `crmId` - номер заявки в CRM (`1001` или `#1001`); `orderId` - id задания в сервисе;
- `hasOrder` - `yes` (только по заказам) / `no` (общие: интеграции, сайт поставщика);
- `supplierId` - поставщик заказа тикета;
- `kind` - тип через запятую: `placement`, `unavailable`, `site`, `ttn`, `marketplace`, `stale`, `refusal`, `payment`, `data`, `crm`, `blackbox`, `stock`;
- `search` - текст в заголовке и описании без учёта регистра; число (`1001`, `#1001`) ищет ещё по номеру заказа и номеру тикета;
- `createdFrom`, `createdTo` - период (ISO-дата).
В ответе у тикета `order` - `{ id, originalId, taskStatus, supplier {id, name} }`.

### POST `/tickets`

```json
{
  "title": "Исполнитель: не грузится сайт поставщика",
  "message": "Таймаут 60 с",
  "severity": "HIGH",
  "orderId": 42,
  "dedupeKey": "bas:site-down:3",
  "screenshots": [{ "url": "https://…/shot.png", "name": "shot.png" }],
  "screenshotKeys": ["screenshots/…png"]
}
```

`severity`: `LOW`, `MEDIUM` (по умолчанию), `HIGH`, `CRITICAL`. `source` ставится сам: `BAS` (ключ) / `PANEL` (пользователь).
`dedupeKey` - пока открыт тикет с тем же ключом, возвращается он, новый не создаётся.
Тикеты приходят в Telegram тем, у кого важность тикета не ниже порога, заданного в настройках бота. Текст тикета - в поле `massage` (так называется колонка в схеме).

---

## 13. Файлы - `/files`

Для доступа к PDF в карточке, списке и плане API-ключу нужно право `files:read`. Без него ссылки и ключ файла в карточке равны `null`, а выдача пропускает задания с обязательным PDF. Поле `checkToken` приходит только в ответе на выдачу проверки.

Файлы хранятся в S3; наружу отдаются подписанные ссылки.

| Метод | Путь | Доступ | Описание |
|---|---|---|---|
| POST | `/files` | scope:files:write | загрузить: multipart, поле `file`, поле `kind` = `TTN` \| `SCREENSHOT` \| `OTHER`; для скриншота задания - `orderId`, `step`, `phase` и `X-Claim-Token` |
| POST | `/orders/:id/screenshots/remove` | ADMIN | `{"ids":[12,14]}` — от 1 до 50 ID скриншотов текущего задания. Ответ `{deleted, detached, failed}` содержит число удалённых файлов, число сохранённых в тикетах и список ID с ошибками. Чужой ID или другой тип файла отклоняет весь запрос (409) |
| GET | `/orders/:id/screenshots` | user | скриншоты задания: `[{ id, key, step, phase, size, createdAt, url }]` |
| POST | `/files/rotation/preview` | user | `{ "rotation"?: {...} }` → `{ total {count, bytes}, toDelete {count, bytes}, keptForTickets }` |
| POST | `/files/rotation/run` | ADMIN | удалить скриншоты по сохранённым правилам ротации сейчас → `{ deleted, bytes, failed }` |
| GET | `/files?kind=&page=&limit=` | user | список (по API-ключу - **403**) |
| GET | `/files/:id` | scope:files:read | метаданные + свежая ссылка `url` |
| GET | `/files/:id/download` | scope:files:read | 302 на файл |
| DELETE | `/files/:id` | ADMIN | удалить |

- Ответ загрузки: `{ "id": 5, "key": "screenshots/2026/12/…png", "url": "https://…", "kind": "SCREENSHOT", "size": 12345, … }` - `key` передаётся в `screenshotKey`, `ttnFileKey`, `screenshotKeys`.
- Скриншот задания: `orderId` (задание), `step` («Страница → шаг», до 200 символов), `phase` = `BEFORE` | `AFTER` | `ERROR` | `OTHER`.
  Файл привязывается к заданию, если API-ключ его взял (`X-Claim-Token` или поле `claimToken`); иначе сохраняется без привязки (в ответе `orderId: null`).
  Ключ из `screenshotKey` отчётов об ошибке тоже привязывается к заданию (`phase: ERROR`).
- По API-ключу `GET /files/:id` и `/download` доступны только для PDF ТТН задания в `PROCESSING` / `WAITING_TTN` / `TTN_RECEIVED` или файла, загруженного этим же ключом; иначе **404**.

---

## 14. CRM SalesDrive - `/crm`

| Метод | Путь | Доступ | Описание |
|---|---|---|---|
| GET | `/crm/sync/status` | scope:crm:sync | состояние синхронизации: настроено ли, поля CRM, курсор, последний прогон, лимиты |
| POST | `/crm/sync/run` | ADMIN / scope:crm:sync | запустить синхронизацию сейчас (тратит лимит SalesDrive; раз в минуту) |
| PATCH | `/crm/sync/settings` | ADMIN | настройки опроса |
| GET | `/crm/sync/test` | ADMIN | проверка подключения: 1 последняя заявка как есть + значения ожидаемых полей (1 запрос из лимита) |
| GET | `/crm/outbox?status=&orderId=&page=&limit=` | scope:crm:sync | очередь записи в CRM (`PENDING`, `SENT`, `FAILED`) |
| POST | `/crm/outbox/:id/retry` | ADMIN | повторить запись |
| POST | `/crm/outbox/flush` | ADMIN / scope:crm:sync | отправить очередь сейчас (раз в минуту) |
| POST | `/crm/outbox/resend-all` | ADMIN | заново записать в CRM ID задания, статус автозаказа и номер ТТН всех заявок (после исправления записи) → `{orders, taskIds, ttns, statusesQueued}` |
| GET | `/crm/sites` | ADMIN | общий справочник сайтов с версией |
| POST | `/crm/sites/import` | ADMIN | предварительный просмотр списка из SalesDrive, один ручной запрос |
| PUT | `/crm/sites` | ADMIN | сохранить общий справочник с проверкой версии |
| GET / PUT | `/suppliers/:id/marketplace` | ADMIN | акции, связи маркетплейсов и исключения поставщика |
| POST | `/crm/dictionaries/import` | ADMIN / scope:crm:sync | загрузить из SalesDrive способы оплаты, доставки и статусы заявки (раз в минуту) |
| GET | `/crm/task-statuses` | scope:crm:sync | статусы для колонки «Статус автозамовлення»: коды, подписи, сопоставление |
| GET | `/crm/refusals/status` | scope:crm:sync | состояние мониторинга отказов |
| POST | `/crm/refusals/run` | ADMIN / scope:crm:sync | проверить отказы сейчас (раз в минуту) |

### PATCH `/crm/sync/settings`

```json
{
  "enabled": true,
  "intervalSec": 180,
  "extraFilters": { "statusId": [1, 2] },
  "resetCursor": "2026-12-01T00:00:00Z",
  "taskStatusValues": { "PLACED": 12, "OUT_OF_STOCK": 15 }
}
```

| Поле | |
|---|---|
| `intervalSec` | ≥ 90 (лимит SalesDrive 1000 запросов/сутки) |
| `extraFilters` | доп. фильтры к `/api/order/list/` SalesDrive |
| `resetCursor` | пройти заявки заново с даты (`null` - с начала окна `lookback`) |
| `taskStatusValues` | код статуса → ID опции списка колонки статуса в CRM (то же, что `PATCH /settings { crmTaskStatusValues }`) |

### Сайты и маркетплейсы

`POST /crm/sites/import` читает `meta.fields[SALESDRIVE_FIELD_SITE].options` через `/api/order/list/` с параметрами `page=1&limit=1`. Возвращает только поле и список сайтов. Никакие заявки не обрабатываются. Панель объединяет список с текущим по ID. Для сохранения передайте полученные из `GET /crm/sites` значения `field` и `version` вместе с полной выборкой в `PUT /crm/sites`. При конфликте версий сервер вернёт 409.

```json
{"field":"sajt","version":null,"sites":[{"id":"117","name":"Магазин","active":true,"marketplace":"Rozetka"}]}
```

У поставщика через `PUT /suppliers/:id/marketplace` задаются разрешённые связи и особые правила.

```json
{"promotions":["SMART"],"links":[{"marketplace":"Rozetka","supplierName":"","requireExternalId":true}],"sites":[]}
```

Поле `sites` у поставщика хранит исключения вида `{"site":"117","marketplace":"Prom"}`. Прежние строки совместимы. Исключение приоритетнее общей привязки и само разрешает площадку. По умолчанию требуется ID. Общие значения шаблона `order.site` и `order.marketplace` доступны независимо от акции. Для акционной доставки с ТТН поставщика используются `marketplace.name`, `marketplace.externalId` и `marketplace.error`. См. `MARKETPLACE-RU.md`.

### POST `/crm/dictionaries/import`

```json
{ "what": ["paymentMethods", "deliveryMethods", "statuses"] }
```

Тело необязательно (по умолчанию - все три; каждый - 1 запрос из лимита SalesDrive):

| Что | Откуда (SalesDrive) | Куда |
|---|---|---|
| `paymentMethods` | `GET /api/payment-methods` | `/payment-methods` (по `crmId`) |
| `deliveryMethods` | `GET /api/shipping-methods` | `/delivery-methods` (по `crmId`) |
| `statuses` | `GET /api/statuses` | справочник статусов CRM (`/settings` → `crmStatuses`) |

- Новые записи создаются, у существующих обновляются название (и активность, если CRM её отдаёт). **Ничего не удаляется.**
- Статусы: роли сохраняются; статус, заведённый заранее без ID (напр. «Відмова»), получает ID по совпадению названия; новые добавляются без ролей.
- Ответ: `{ "paymentMethods": { "total": 2, "created": 2, "updated": 0, "unchanged": 0 }, "deliveryMethods": {…}, "statuses": {…} }`.
  Ошибка одного справочника не мешает остальным: `{ "statuses": { "error": "…" } }`.
- В Telegram-боте: Настройки → 🗂 Статусы CRM → «⬇️ Загрузить из CRM».

Поля заявки SalesDrive, с которыми работает сервис (имена - в `.env`):

| Поле CRM | Ключ по умолчанию | Смысл |
|---|---|---|
| Автозамовлення | `avtozamovlenna_2` | передать заявку в сервис (фильтр `filter[avtozamovlenna_2][]=1`) |
| Авто ТТН | `avtoTTN` | ставить ТТН на маркетплейс |
| ТТН постачальника | `supplierTTN` | только для справки (`crmSupplierTtn`), на вариант задания не влияет |
| ID Автозамовлення | `iDAvtozamovlenna` | сервис пишет сюда ID задания |
| Статус / ошибка / номер у поставщика | `SALESDRIVE_FIELD_TASK_*` | колонки, которые заполняет сервис |
| Коментар для постачальника | `SALESDRIVE_FIELD_SUPPLIER_COMMENT` | заполнен - уходит поставщику вместо вариантов и шаблона (`supplierComment` в задании, `commentSource: CRM` в плане) |

---

## 14a. ИИ-помощник - `/ai`

| Метод | Путь | Доступ | Описание |
|---|---|---|---|
| GET | `/ai/status` | user | `{ enabled, provider, model }` - включён, если на сервере задан `AI_API_KEY` |
| POST | `/ai/template-assist` | ADMIN | написать шаблон / шаги / селекторы по описанию и HTML |

```json
{
  "supplierId": 3,
  "variant": "OWN_TTN",
  "messages": [{ "role": "user", "content": "Шаги для выбора отделения Новой почты" }],
  "html": [{ "label": "Оформление", "content": "<form>…</form>" }],
  "draft": "{ \"forms\": [...] }"
}
```

Ответ: `{ reply, blocks: [{ index, kind, json, valid, errors }], repaired, truncated, model, usage {inputTokens, outputTokens} }`.
`kind` - `template` | `steps` | `step` | `popups` | `selector` | `other`; `valid` - прошёл проверку схемы шаблона. Если в JSON есть ошибки,
сервер один раз просит модель исправить их (`repaired: true`). `messages` - история диалога (последнее - от пользователя, до 40);
`html` - до 10 фрагментов (скрипты, стили, svg и base64 убираются, всего до `AI_MAX_HTML_CHARS`); `draft` - несохранённый текст редактора.
Ошибки провайдера - **502**, лимит `AI_RATE_PER_HOUR` на пользователя - **429**, ключ не задан - **503**.

---

## 14b. Сервисные заявки - `/service-orders`

По расписанию создать заявку в SalesDrive с указанным статусом и товарами по артикулу (создаётся через `POST /api/orders` SalesDrive тем же ключом `SALESDRIVE_API_KEY`, ему нужно право на создание заявок).

| Метод | Путь | Доступ | Описание |
|---|---|---|---|
| GET | `/service-orders` | user | `{ items: [задачи], meta: { apiKeyConfigured, timezone } }` |
| POST | `/service-orders` | ADMIN | создать задачу (тело ниже) → `201` |
| PATCH | `/service-orders/:id` | ADMIN | изменить любые поля; `nextRunAt` пересчитывается |
| DELETE | `/service-orders/:id` | ADMIN | удалить задачу и журнал (заявки в CRM остаются) |
| POST | `/service-orders/:id/run` | ADMIN | создать заявку сейчас → `{ ok, crmOrderId, error, items }` |
| GET | `/service-orders/:id/runs` | user | журнал: `[{ createdAt, manual, ok, crmOrderId, error, items }]` |
| POST | `/service-orders/resolve` | user | `{ items: [{ sku, quantity, price? }] }` → найденные товары: `name`, `price`, `crmProductId`, `source` (`crm` \| `base` \| `none`) |

```json
{
  "name": "Ежедневный пробник",
  "enabled": true,
  "statusId": 12,
  "items": [{ "sku": "AB-1", "quantity": 2 }, { "sku": "CD-2", "quantity": 1, "price": 150 }],
  "scheduleType": "DAILY",
  "time": "09:00",
  "weekdays": [1, 3, 5]
}
```

`scheduleType`: `DAILY` (нужен `time` "HH:mm"; `weekdays` 1-7 = пн-вс, пусто - каждый день) или `ONCE` (нужен `runAt`, ISO; прошедшее время - **400**).
Время - в `SALESDRIVE_TIMEZONE`. В задаче: `nextRunAt`, `lastRunAt`, `lastOk`, `lastError`, `lastCrmId`, `runsCount`.

---

## 15. Настройки - `/settings`

| Метод | Путь | Доступ | Описание |
|---|---|---|---|
| GET | `/settings` | user | все настройки + `meta` (роли статусов CRM, коды статусов задания) |
| GET | `/settings/checklist` | user | чек-лист настройки: что сделано, что нет |
| PATCH | `/settings` | ADMIN | частичное обновление групп |

### PATCH `/settings`

```json
{
  "refusalMonitoring": {
    "enabled": true,
    "intervalSec": 300,
    "windowHours": 72,
    "statusIds": [],
    "useRejectionReason": true,
    "autoCancelBeforeSupplier": true
  },
  "crmStatuses": {
    "items": [
      { "name": "Відмова", "id": 9, "roles": ["REFUSAL"] },
      { "name": "Скасовано", "id": 10, "roles": ["REFUSAL"] },
      { "name": "Замовлено у постачальника", "id": 4, "roles": ["ON_PLACED"] },
      { "name": "Відправлено", "id": 5, "roles": ["ON_TTN"] },
      { "name": "Помилка автозамовлення", "id": 11, "roles": ["ON_FAILED"] }
    ]
  },
  "crmTaskStatusValues": { "values": { "PLACED": 12, "OUT_OF_STOCK": 15 }, "enabled": true, "skip": ["QUEUED", "PROCESSING"] },
  "blackbox": {
    "enabled": true,
    "recheck": "PERIOD",
    "periodHours": 24,
    "scope": "ALL",
    "holdMinTracks": 2,
    "holdMinLoss": 500,
    "lookbackMonths": 12,
    "action": "HOLD"
  },
  "methodGroups": {
    "delivery": [{ "key": "np", "name": "Нова пошта", "crmIds": [1, 9] }],
    "payment": [{ "key": "cod", "name": "Наложенный платёж", "crmIds": [2] }]
  },
  "screenshotRotation": {
    "enabled": true,
    "rules": [
      { "statuses": ["COMPLETED"], "afterDays": 7 },
      { "statuses": ["FAILED", "CANCELED"], "afterDays": 30 }
    ],
    "orphanDays": 30,
    "keepTicketShots": true,
    "keepErrorShots": false
  }
}
```

- `refusalMonitoring` - мониторинг отказа покупателя: `intervalSec` ≥ 120, `windowHours` - сколько часов после создания задания следить,
  `autoCancelBeforeSupplier` - снять задание автоматически, если отказ пришёл до заказа у поставщика.
- `crmStatuses.items[].roles`: `REFUSAL` - отказ покупателя; `ON_PLACED` / `ON_TTN` / `ON_FAILED` - какой статус заявки ставить в CRM на этом этапе.
- `crmTaskStatusValues.values` - код статуса задания → ID опции списка (иначе пишется текст).
- `blackbox` - проверка покупателя в BlackBox: `recheck` `EVERY_ORDER` (каждый заказ) / `PERIOD` (по телефону раз в `periodHours`, 1-2160);
  `scope` `ALL` / `COD`; порог - `holdMinTracks` (1-100) **или** `holdMinLoss` грн (0 - не учитывать), невыкупы за `lookbackMonths` (0 - все);
  `action` `HOLD` (ждёт оператора) / `FLAG` (только пометка). Ниже порога - `buyerRisk: NOTICE`. В `GET /settings` - `meta.blackboxConfigured`.
- `methodGroups` - группы способов доставки и оплаты для блоков `IF` шаблона (`"when": {"delivery": ["group:np"]}`):
  `key` - латиница, цифры, `_`, `-` (до 40), уникален; `crmIds` - ID способов в CRM. Передаётся целиком.
- `screenshotRotation` - ротация скриншотов исполнителя (раз в час): правила `{statuses, afterDays}` (статусы задания, 1-3650 дней; действует самый короткий подходящий срок),
  `orphanDays` - скриншоты без задания (`null` - не трогать), `keepTicketShots` - не удалять приложенные к тикетам, `keepErrorShots` - не удалять снятые при ошибке. По умолчанию выключена.

---

## 16. Telegram - `/telegram`

| Метод | Путь | Доступ | Описание |
|---|---|---|---|
| POST | `/telegram/webhook` | секрет | вебхук Telegram (`TELEGRAM_MODE=webhook`; заголовок `X-Telegram-Bot-Api-Secret-Token`) |
| POST | `/telegram/link-code` | user | код привязки: `{ "code", "expiresAt", "command": "/start <код>", "deepLink": "https://t.me/<бот>?start=<код>" }` |
| GET | `/telegram/me` | user | Своя привязка, доступные типы notificationKinds и список исключений mutedKinds |
| PATCH | `/telegram/me` | user | Изменить свои настройки. Передайте хотя бы одно поле из `{"notify":true,"minSeverity":"MEDIUM","mutedKinds":["lowBalance","placement"]}`. Пустой массив включает все типы |
| DELETE | `/telegram/me` | user | отвязать свой Telegram |
| GET | `/telegram/links` | ADMIN | все привязки |
| DELETE | `/telegram/links/:id` | ADMIN | отвязать |

Стартовые администраторы бота - `TELEGRAM_ADMIN_IDS` в `.env`.

---

## 17. Справочники

Доступ: чтение - `scope:products:read` / `scope:dictionaries:read`, изменение - `…:write`.

### Товары - `/products`

| Метод | Путь | Описание |
|---|---|---|
| GET | `/products?search=&isActive=` | список |
| GET | `/products/:id` | товар |
| POST | `/products` | `{ "name": "Кросівки", "model": "X1", "article": "AB-1", "price": 1200, "isActive": true, "supplierId": 3 }` |
| PATCH | `/products/:id` | те же поля, частично (`supplierId` - поставщик товара, если в заявке не пришёл) |
| DELETE | `/products/:id` | удалить |

Способы оплаты и доставки можно не вводить вручную - `POST /crm/dictionaries/import` ([§14](#14-crm-salesdrive--crm)).

### Способы доставки - `/delivery-methods`

| Метод | Путь | Описание |
|---|---|---|
| GET | `/delivery-methods?search=&isActive=` | список |
| GET | `/delivery-methods/crm/:id` | по ID в CRM |
| GET | `/delivery-methods/:id` | по ID |
| POST | `/delivery-methods` | `{ "name": "Нова Пошта", "crmId": 1, "isActive": true }` |
| PATCH | `/delivery-methods/:id` | частично; `{ "ttnPdfCode": "ukrposhta" }` - код страницы для `{delivery_code}`; `{ "ttnPdfUrl": "{base}/ukrposhta/print/{ttn}" }` - своя ссылка на PDF ТТН |
| DELETE | `/delivery-methods/:id` | удалить |

`ttnPdfUrl` - откуда скачивать PDF нашей ТТН, если поставщику нужен файл: `{base}` - адрес SalesDrive, `{ttn}` - номер (обязателен),
начало - `http(s)://` или `{base}`, иначе **400**. `null` - общая `SALESDRIVE_TTN_PDF_URL` с кодом страницы.
`ttnPdfCode` - код страницы службы в SalesDrive для `{delivery_code}` (латиница, цифры, `-`, `_`; иначе **400**). `null`: для Новой почты
`nova-poshta`, для остальных PDF не скачивается (если нет своей ссылки).

### Способы оплаты - `/payment-methods`

| Метод | Путь | Описание |
|---|---|---|
| GET | `/payment-methods?search=&isActive=` | список |
| GET | `/payment-methods/:id` | по ID |
| POST | `/payment-methods` | `{ "name": "Накладений платіж", "crmId": 2, "isActive": true }` |
| PATCH | `/payment-methods/:id` | частично |
| DELETE | `/payment-methods/:id` | удалить |

---

## 18. Справочник значений

### Статусы задания (`taskStatus`)

| Статус | Значит | Кто переводит дальше |
|---|---|---|
| `NEW` | в очереди | Исполнитель (`claim`) |
| `PROCESSING` | Исполнитель оформляет заказ | Исполнитель (`placement`, `unavailable`) / watchdog → `FAILED` |
| `WAITING_TTN` | заказ размещён, ждём ТТН поставщика | Исполнитель (`ttn`) / таймаут → `FAILED` |
| `TTN_RECEIVED` | ТТН есть, исполнитель ставит её на маркетплейс | Исполнитель (`marketplace`) |
| `COMPLETED` | готово | - |
| `FAILED` | ошибка (`failReason`) | панель: `retry` / снять |
| `CANCELED` | снято (`canceledBy`: `USER`, `CRM`, `REFUSAL`) | панель: `retry` |
| `AWAITING_DECISION` | ждём решения оператора: товар на нашем складе, покупатель в BlackBox и/или товары у разных поставщиков (`decisionReasons`) | панель/бот: `decision`, выбор поставщика (`PATCH supplierId`); снять |
| `OWN_STOCK` | отправка со своего склада, исполнитель не участвует | панель/бот: `decision SUPPLIER`; снять |

### Причины ошибки (`failReason`)

`AUTH_FAILED`, `SITE_CHANGED`, `PRICE_CHANGED`, `OUT_OF_STOCK`, `PAYMENT_METHOD_MISMATCH`, `CART_MISMATCH` (корзина не совпала), `OTHER`, `NO_RESPONSE` (исполнитель пропал), `TTN_TIMEOUT`, `MARKETPLACE_FAILED`.

### Статусы для колонки «Статус автозамовлення» в CRM

| Код | Подпись в CRM |
|---|---|
| `QUEUED` | В черзі |
| `NO_SUPPLIER` | Не визначено постачальника |
| `WAITING_CRM_TTN` | Очікує ТТН у CRM |
| `WAITING_TTN_PDF` | Очікує PDF ТТН |
| `PROCESSING` | Оформлюється у постачальника |
| `WAITING_SUPPLIER_TTN` | Розміщено, очікує ТТН постачальника |
| `SETTING_MARKETPLACE_TTN` | ТТН отримано, встановлюється на маркетплейс |
| `PLACED` | Успішно розміщено |
| `OUT_OF_STOCK` | Немає товару у постачальника |
| `PRICE_CHANGED` | Змінилась ціна у постачальника |
| `AUTH_FAILED` | Помилка авторизації у постачальника |
| `SITE_CHANGED` | Змінився сайт постачальника |
| `TTN_TIMEOUT` | Не отримано ТТН від постачальника |
| `MARKETPLACE_FAILED` | Помилка встановлення ТТН на маркетплейс |
| `FAILED` | Помилка розміщення |
| `REFUSED` | Відмова покупця |
| `CANCELED` | Скасовано |

### Режимы ТТН

| Где | Значения |
|---|---|
| Поставщик `ttnMode` | `SUPPLIER_TTN`, `OWN_TTN`, `BOTH` (+ `ttnFileRequired`) |
| Задание `ttnMode` | `SUPPLIER_TTN`, `OWN_TTN` (для `BOTH` - по наличию ТТН в заявке) |
| Условие страницы/шага шаблона | `ALWAYS`, `OWN_TTN`, `OWN_TTN_FILE`, `SUPPLIER_TTN` |


## Справочник Новой почты

| Метод | Путь | Кто | Описание |
|---|---|---|---|
| GET | `/novaposhta/status` | user | `{ enabled, hasApiKey, intervalHours, count, isRunning, startedAt, lastSuccessAt, lastError, lastErrorAt, lastTotal, lastRemoved, nextAt }` |
| POST | `/novaposhta/sync` | ADMIN | загрузить справочник сейчас - в фоне, ответ 202 `{ started: true }`; уже идёт - 409 |
| GET | `/novaposhta/warehouses?q=` | user | поиск по городу, номеру, тексту названия или коду: `[{ ref, number, cityName, cityRef, category, description, prefix }]` (до 20) |
