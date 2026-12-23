# Инструкция для AI-агента: исполнитель (Runner) «Автозаказ у поставщика»

Документ для разработчика или AI-агента, который пишет **исполнитель** (Runner) - программу браузерной
автоматизации, которая выполняет задания сервиса. Исполнителем может быть скрипт BAS (BrowserAutomationStudio)
или программа на Python/Node с Playwright/Selenium: API и план для них одинаковые. Несколько исполнителей
разных видов могут работать одновременно (каждый со своим API-ключом, при желании - только для своего
поставщика через `claim {supplierId}`).

Скрипт берёт задания у сервиса «Автозаказ», оформляет заказ на сайте поставщика по готовому плану
и отчитывается сервису. Всё, что нужно знать о сайте поставщика, приходит в плане: селекторы,
значения, порядок шагов. **Ничего про конкретного поставщика в скрипте не хардкодить.**

Справочник API целиком - `docs/API.md`. Здесь - то, что нужно исполнителю, в порядке работы.

---

## 1. Что должен уметь скрипт (кратко)

1. В цикле брать задание: `POST /api/orders/claim`.
2. Пока работает с заданием - раз в 60-90 с слать `POST /api/orders/:id/heartbeat` (отдельным потоком / таймером).
3. Выполнить план (`plan` из ответа claim): войти в кабинет, найти товары, положить в корзину, оформить заказ.
   Шаги: `FILL`, `SELECT`, `CLICK`, `UPLOAD`, `CHECK`, `WAIT_FOR`, `READ`, `COUNT`, `VERIFY_CART` и блоки `REPEAT`, `IF`, `FOR_EACH_ITEM`.
4. Закрывать всплывающие окна (`plan.popups`).
5. Делать скриншоты, где указано (`screenshot` у шага), и при любой ошибке; загружать их `POST /api/files`.
6. Отчитаться: `POST /api/orders/:id/placement` (успех с номером заказа или ошибка с причиной).
7. Если ТТН создаёт поставщик - дождаться её на сайте и отправить `POST /api/orders/:id/ttn`.
8. Если задание перешло в `TTN_RECEIVED` - поставить ТТН на маркетплейсе и отправить `POST /api/orders/:id/marketplace`.
9. Товара нет / другая цена - `POST /api/orders/:id/unavailable`. Сайт изменился (элемент не найден) - `POST /api/orders/:id/template-mismatch`.
10. Сохранять cookies кабинета поставщика после входа (`PUT /api/suppliers/:id/cookies`) и использовать их в следующий раз.
11. Между заданиями брать **проверки** заказов у поставщика: `POST /api/checks/claim` → план → `POST /api/checks/:id/result`
    (статус заказа и ТТН поставщика по шаблонам мониторинга, раздел 10a).

---

## 2. Настройки скрипта

| Параметр | Пример | Описание |
|---|---|---|
| `API_BASE` | `https://auto.example.ua/api` | адрес сервиса, всегда с `/api` |
| `API_KEY` | `ao_…` | ключ из панели: **API-ключи → Создать** (выдаётся один раз) |
| `SUPPLIER_ID` | пусто или `3` | брать задания только этого поставщика (если скрипт обслуживает одного) |
| `THREADS` | `1-5` | сколько заданий параллельно; каждому потоку - свой браузер и свой `claimToken` |
| `IDLE_DELAY_SEC` | `30` | пауза, если заданий нет (`204`) |
| `HEARTBEAT_SEC` | `60` | период heartbeat (не реже раза в 2 мин; сервис ждёт до 15 мин) |
| `HTTP_TIMEOUT_SEC` | `30` | таймаут запроса к API |

Права ключа (выставляются при создании, по умолчанию - набор исполнителя):
`orders:read`, `orders:write`, `tickets:write`, `dictionaries:read`, `files:read`, `files:write`, `suppliers:read`, `suppliers:credentials`.
Без `suppliers:credentials` логин/пароль в план не подставятся (будет предупреждение в `plan.warnings`).

---

## 3. Запросы к API: общие правила

- Авторизация: заголовок **`X-API-Key: ao_…`** (или `Authorization: ApiKey ao_…`).
- Тело - JSON, `Content-Type: application/json`. Файлы - `multipart/form-data`.
- Проверка ключа при старте: `GET /api/api-keys/whoami` → `200` с данными ключа и его `scopes`. `401` - ключ неверный или отозван.
- После `claim` во **всех** запросах по заданию передавать `claimToken`: заголовком **`X-Claim-Token: <uuid>`** (проще всего всегда в заголовке)
  или полем `claimToken` в теле.
- Ошибка всегда в виде `{ "message": "…", "details"?: {…} }`, ошибка валидации - `400` с `errors`.

| Код | Что делать исполнителю |
|---|---|
| `200`, `201` | ок |
| `204` | (только claim) заданий нет - подождать `IDLE_DELAY_SEC` |
| `400` | ошибка в теле запроса. Записать в лог `message` и `errors`, **не повторять** тот же запрос |
| `401` | ключ неверный - остановить скрипт, уведомить человека |
| `403` | нет права (scope) или IP не в белом списке ключа - остановить, уведомить |
| `404` | задание/файл не найдено - бросить задание |
| `409` | задание уже не ваше (выдали заново, отменили, закрыли) или недопустимый переход - **прекратить работу с заданием**, ничего не повторять |
| `413` | файл больше лимита (15 МБ) - сжать скриншот / не прикладывать |
| `429` | лимит запросов ключа - подождать `Retry-After` секунд и повторить |
| `5xx`, таймаут, обрыв | повторить тот же запрос через 5, 15, 30, 60 с (до ~5 раз). Отчёты идемпотентны - повтор безопасен |

**Идемпотентность.** Повтор `placement` (с тем же `supplierOrderId`), `ttn` (тот же номер), `marketplace`, `heartbeat`
после сетевой ошибки возвращает `200` и не создаёт дублей в CRM. Поэтому при сетевой ошибке **всегда повторять отчёт**,
а не оформлять заказ заново.

---

## 4. Жизненный цикл задания

```
NEW ──claim──▶ PROCESSING ──placement ok──▶ WAITING_TTN ──ttn──▶ COMPLETED            (ТТН создаёт поставщик)
                   │                     ├──▶ COMPLETED                                   (наша ТТН уже передана поставщику)
                   │                     └──▶ TTN_RECEIVED ──marketplace ok──▶ COMPLETED  (нужно поставить ТТН на маркетплейсе)
                   └──placement fail / unavailable──▶ FAILED
```

| `taskStatus` | Что значит для исполнителя |
|---|---|
| `NEW` | в очереди, исполнитель его не трогает (claim выдаст сам) |
| `PROCESSING` | взято вами: оформляйте, шлите heartbeat |
| `WAITING_TTN` | заказ размещён, ждём ТТН поставщика: найти ТТН в кабинете → `POST /ttn` |
| `TTN_RECEIVED` | ТТН есть, нужно поставить её на маркетплейсе → `POST /marketplace` |
| `COMPLETED` | готово, больше ничего не делать |
| `FAILED` | ошибка (оператор разберёт) - не трогать |
| `CANCELED`, `AWAITING_DECISION`, `OWN_STOCK` | не для исполнителя (claim такие не выдаёт) |

После `placement` ответ содержит новый `taskStatus` - по нему и решать, что дальше.

**Watchdog сервиса:** нет heartbeat дольше 15 мин в `PROCESSING` → задание `FAILED` (`NO_RESPONSE`) и тикет «проверьте вручную».
В очередь оно **не** возвращается (иначе возможен второй заказ). Поэтому heartbeat - обязателен всё время работы.

---

## 5. Основной цикл (псевдокод)

```text
start:
  GET /api-keys/whoami                         # проверить ключ
loop:
  r = POST /orders/claim {supplierId?}
  if r.status == 204: sleep(IDLE_DELAY_SEC); continue
  task = r.body;  token = task.claimToken;  plan = task.plan
  start_heartbeat(task.id, token)              # фон: каждые HEARTBEAT_SEC
  try:
     result = run_plan(task, plan)             # раздел 7
     rep = POST /orders/{id}/placement {success:true, supplierOrderId: result.supplierOrderId, vars: reported_vars}
     if rep.taskStatus == "WAITING_TTN":  wait_supplier_ttn(task)        # раздел 10
     if rep.taskStatus == "TTN_RECEIVED": set_marketplace_ttn(task)      # раздел 11
  catch Unavailable as e:   POST /orders/{id}/unavailable {...}
  catch CartMismatch as e:  POST /orders/{id}/placement {success:false, reason:"CART_MISMATCH", error, screenshotKey}
  catch SiteChanged as e:   POST /orders/{id}/template-mismatch {...}; POST /placement {success:false, reason:"SITE_CHANGED", ...}
  catch AuthFailed as e:    POST /placement {success:false, reason:"AUTH_FAILED", ...}
  catch Temporary as e:     POST /placement {success:false, retryable:true, reason:"OTHER", ...}   # только если заказ точно НЕ отправлен
  catch Conflict409:        # задание не ваше - просто выйти
  finally:
     stop_heartbeat(); close_browser_or_clear_session()
```

Важно: если неизвестно, ушёл ли заказ поставщику (браузер упал после нажатия «Оформить»), **не ставить `retryable: true`**.
Отправить `success:false, submitted:true, error:"…"` - сервис пометит задание «неизвестно, оформлен ли заказ»
(`placementUncertain`), и вернуть его в очередь можно будет только после проверки кабинета оператором.

---

## 6. Эндпоинты исполнителя

### 6.1 `POST /api/orders/claim` - взять задание

```json
{ "supplierId": 3 }
```
Тело необязательно. Ответ `204` - заданий нет. Ответ `200`:

```json
{
  "id": 42, "originalId": "1001", "taskStatus": "PROCESSING", "claimToken": "6f1c2a…",
  "supplierId": 3, "supplier": { "id": 3, "name": "Фортуна", "ttnMode": "BOTH" },
  "ttnMode": "OWN_TTN", "ttnFileRequired": true,
  "deliveryNumber": "20450000000001", "ttnFileDownloadUrl": "https://…",
  "setupTransportNumber": false,
  "items": [{ "id": 7, "name": "Кросівки", "sku": "AB-1", "variant": "42", "quantity": 2, "price": "1250.00" }],
  "plan": { … }
}
```
Сохранить `id` и `claimToken` вместе - это «пропуск» к заданию. Выдача атомарна: два потока одно задание не получат.

### 6.2 `GET /api/orders/:id/plan` - план заново

Тот же `plan`, что в ответе claim. Нужен, если поток перезапустился, или чтобы получить свежую подписанную ссылку на PDF ТТН.

### 6.3 `POST /api/orders/:id/heartbeat` - «ещё работаю»

```json
{ "step": "Корзина → Очистить корзину", "vars": { "cartCount": 5 }, "balance": "5 000,00 грн" }
```
Заголовок `X-Claim-Token`. Все поля необязательны:
- `step` (до 200 символов) - где сейчас скрипт: «Страница → шаг». Видно оператору в карточке задания;
- `vars` - переменные с `report: true`, прочитанные к этому моменту (раздел 8.3);
- `balance` - баланс кабинета, если прочитан (раздел 12a). Можно и переменной `balance` в `vars`.

Ответ `{ "ok": true, "lockedUntil": "…" }`. В `WAITING_TTN` (исполнитель после `placement` сам ждёт ТТН) heartbeat тоже принимается:
`{ "ok": true, "lockedUntil": null, "taskStatus": "WAITING_TTN" }` - это не потеря задания; срок ожидания ТТН он не продлевает. Слать каждые 60-90 с **и** можно дополнительно при входе на новую страницу.
`409` → задание отобрали: немедленно прекратить.

### 6.4 `POST /api/orders/:id/placement` - результат оформления

Успех:
```json
{ "success": true, "supplierOrderId": "SUP-12345", "vars": { "paymentDetails": "UA21…", "paymentAmount": "2500.00" } }
```
Ошибка:
```json
{ "success": false, "reason": "SITE_CHANGED", "error": "Кнопка «Оформить» не найдена", "retryable": false, "screenshotKey": "auto-order/screenshot/…png" }
```

| Поле | |
|---|---|
| `success` | обязательно |
| `supplierOrderId` | номер заказа у поставщика (из шага `READ` с `fieldKey: "supplierOrderId"`), до 128 символов |
| `supplierId` | только если заказ оформлен у другого поставщика |
| `error` | обязательно при `success: false`, до 5000 символов, понятным языком |
| `reason` | `AUTH_FAILED` (не вошли), `SITE_CHANGED` (нет элемента), `PRICE_CHANGED`, `OUT_OF_STOCK`, `PAYMENT_METHOD_MISMATCH`, `CART_MISMATCH` (корзина не совпала), `ABORTED` (оператор остановил задание вручную), `OTHER` |
| `retryable` | `true` - временная ошибка (сайт не открылся, таймаут) **и заказ точно не отправлен**: задание вернётся в очередь **с паузой** (`TASK_RETRY_DELAY_SEC` x номер попытки, по умолчанию 5 мин, не больше часа) - сразу повторно не выдаётся |

**Остановили задание вручную** (оператор нажал «Стоп» в исполнителе) - отправьте `placement {success:false, reason:"ABORTED", error:"…"}`.
Задание уйдёт в `FAILED` и **не** вернётся в очередь само, даже с `retryable: true`; ручная остановка не считается ошибкой поставщика
(авто-пауза поставщика её не учитывает). Если «Оформить» уже нажали - добавьте `submitted: true`. Вернуть - кнопкой «Повторить» в панели.
| `submitted` | `true` - кнопку оформления уже нажали, а результат неясен (нет страницы успеха, браузер упал). Автоповтора не будет, задание помечается «неизвестно, оформлен ли заказ» |
| `screenshotKey` / `screenshotUrl` | скриншот момента ошибки |
| `vars` | переменные с `report: true` |
| `charged` | сколько списано с баланса у поставщика за этот заказ (число или строка с сайта: «-1 250,50 грн»; знак не важен) |
| `balance` | баланс кабинета после списания |

Ответ - задание с новым `taskStatus` (`WAITING_TTN` / `TTN_RECEIVED` / `COMPLETED` / `FAILED` / `NEW` при retryable).

### 6.5 `POST /api/orders/:id/unavailable` - нет товара / другая цена

```json
{
  "items": [
    { "itemId": 7, "reason": "OUT_OF_STOCK" },
    { "sku": "AB-2", "reason": "PRICE_CHANGED", "supplierPrice": 950 },
    { "itemId": 9, "reason": "NOT_FOUND", "comment": "нет в поиске" }
  ],
  "screenshotKey": "auto-order/screenshot/…png"
}
```
`itemId` - из `plan.search.items[].itemId` / `cart[].itemId`; можно `sku` (сервис найдёт позицию и по артикулу без приставки).
`reason`: `OUT_OF_STOCK` (по умолчанию), `NOT_FOUND`, `PRICE_CHANGED` (+ `supplierPrice`). Задание → `FAILED`, оператор получит уведомление.
Заказ при этом **не оформлять**. Отдельный `placement` после `unavailable` не нужен.

### 6.6 `POST /api/orders/:id/template-mismatch` - сайт изменился

```json
{
  "formId": 3, "selectorId": 31, "pageType": "CHECKOUT", "selector": "#ttn",
  "pageUrl": "https://supplier.ua/checkout", "message": "Элемент не найден за 10000 мс",
  "screenshotKey": "auto-order/screenshot/…png"
}
```
Обязательно только `message`. `formId` - из `plan.pages[].formId`, `selectorId` - `id` шага, `popupId` - если не закрылось окно из `plan.popups`.
Создаёт тикет «Изменился сайт поставщика» (без дублей). После него - `placement {success:false, reason:"SITE_CHANGED"}`.
Не вызывать для шагов с `required: false`.

### 6.7 `POST /api/orders/:id/ttn` - ТТН поставщика

```json
{ "deliveryNumber": "20450000000001", "ttnFileKey": "auto-order/ttn/…pdf", "carrier": "novaposhta" }
```
Только из `WAITING_TTN` (раньше `placement` → `409`). `deliveryNumber` 5-64 символа. PDF - `ttnFileKey` (после загрузки) или `ttnFileUrl` (http/https), необязательно.
`carrier`: `novaposhta` | `ukrposhta` | `meest` | `rozetka_delivery` (по умолчанию - из заявки). Ответ - задание (`COMPLETED` или `TTN_RECEIVED`).

### 6.8 `POST /api/orders/:id/ttn-file` - загрузить PDF ТТН поставщика

`multipart/form-data`: поле `file` (PDF), заголовок `X-Claim-Token`. Ответ - задание. Можно вместо `ttnFileKey` в `/ttn`.

### 6.9 `GET /api/orders/:id/ttn-file` и `POST /api/orders/:id/ttn-file/fetch` - наш PDF ТТН

Если поставщику нужно загрузить **нашу** ТТН (PDF), ссылка уже есть в плане: шаг `UPLOAD` со значением `value` (подписанная ссылка, живёт ограниченное время).
Скачать файл по ссылке во временную папку и загрузить в `input[type=file]`.
Ссылка истекла (403 от хранилища) → `GET /api/orders/:id/plan` заново. Файла нет совсем → `POST /ttn-file/fetch` (сервис перекачает из CRM), затем план заново.

### 6.10 `POST /api/orders/:id/marketplace` - ТТН на маркетплейсе

```json
{ "success": true }
{ "success": false, "error": "Маркетплейс не принял ТТН", "screenshotKey": "…" }
```
Только из `TTN_RECEIVED`. Успех → `COMPLETED`, ошибка → `FAILED` + тикет.

### 6.11 `POST /api/files` - загрузить скриншот / файл

`multipart/form-data`: `file`, `kind` = `SCREENSHOT` | `TTN` | `OTHER`. Для скриншота задания ещё:
`orderId` (id задания), `step` (`"Страница → шаг"`, до 200 символов), `phase` (`BEFORE` | `AFTER` | `ERROR` | `OTHER`)
и заголовок `X-Claim-Token`. Тогда скриншот виден в карточке задания, учитывается в счётчике и в ротации. Ответ `201`:
```json
{ "id": 15, "key": "auto-order/screenshot/2026/12/…png", "url": "https://…", "size": 123456, "orderId": 42, "phase": "AFTER" }
```
`orderId: null` в ответе - задание не ваше (не тот `claimToken`): файл сохранён без привязки, работу это не останавливает.
`key` передавать в `screenshotKey` / `ttnFileKey`. До 15 МБ. Список файлов по ключу недоступен (403) - это нормально.

### 6.12 Доступ в кабинет поставщика

| Метод | Путь | Описание |
|---|---|---|
| GET | `/api/suppliers/:id/credentials` | `{ login, password, cookies, cookiesUpdatedAt }` (расшифровано; не логировать!) |
| PUT | `/api/suppliers/:id/cookies` | `{ "cookies": <любой формат: массив объектов, строка, JSON> }` до 256 КБ - после успешного входа |
| DELETE | `/api/suppliers/:id/cookies` | сбросить, если cookies больше не работают |
| PUT | `/api/suppliers/:id/balance` | `{ "balance": "12 000,00" }` - баланс кабинета вне задания (раздел 12a) |

Логин и пароль приходят и в плане - как значения шагов страницы `LOGIN` (`credentials.login`, `credentials.password`).
Рекомендуемый порядок: загрузить cookies → открыть сайт → если уже авторизованы, пропустить страницу `LOGIN`; иначе выполнить её шаги и сохранить новые cookies.

### 6.13 `POST /api/tickets` - сообщить о проблеме вне задания

```json
{ "title": "Исполнитель: закончилось место на диске", "message": "…", "severity": "HIGH", "orderId": 42, "dedupeKey": "bas:disk", "screenshotKeys": ["…"] }
```
`severity`: `LOW` | `MEDIUM` | `HIGH` | `CRITICAL`. По заданию обычно не нужен: ошибки `placement` / `unavailable` / `template-mismatch` создают тикеты сами.

---

## 7. План: как его выполнять

### 7.1 Структура

```json
{
  "orderId": 42, "crmId": "1001",
  "supplier": { "id": 3, "name": "Фортуна", "code": "MLF", "ttnMode": "OWN_TTN", "skuSuffix": "(OD)", "paymentMode": "BALANCE" },
  "ttnMode": "OWN_TTN", "ttnFileRequired": true, "ttnPolicy": "по нашей ТТН + PDF",
  "template": { "id": 9, "name": "Фортуна", "version": 4, "appliesTo": "OWN_TTN" },
  "comment": "Заказ 1001, НП Київ Відділення №1",
  "delivery": { "method": "Нова пошта", "methodId": 9, "groups": ["np"] },
  "payment": { "method": "Накладений платіж", "methodId": 2, "groups": ["cod"] },
  "supplierPayment": { "mode": "BALANCE", "note": null },
  "trackBalance": true,
  "cart": [{ "itemId": 7, "sku": "AB-1", "name": "Кросівки", "variant": "42", "quantity": 2 }],
  "search": { "startUrl": "https://supplier.ua/catalog", "items": [{ "itemId": 7, "sku": "AB-1", "name": "Кросівки", "quantity": 2, "price": "1250.00", "query": "AB-1", "url": null }] },
  "pages": [ … ],
  "popups": [ … ],
  "warnings": [],
  "ok": true
}
```

- Адрес сайта в плане не передаётся отдельно: первая страница (обычно `LOGIN`) содержит `url`. `search.startUrl` - страница поиска товаров (может быть `null`).
- `pages` - выполнять **по порядку**. Каждая страница: `formId`, `name`, `pageType` (`LOGIN`, `SEARCH`, `PRODUCT`, `CART`, `CHECKOUT`, `SUCCESS`, `TTN`, `OTHER`),
  `url` (открыть, если не `null`; иначе страница открывается предыдущими шагами), `perItem`, `steps`.
- `perItem: true` (страница товара): вместо `steps` - `items[]`, у каждого товара свои `url` / `search {query, url}` и `steps`.
  Для каждого товара: открыть `url` (или `search.url`, или поиск по `search.query` на `plan.search.startUrl`), выполнить его `steps`.
- `perItem: false` (корзина, оформление): один список `steps`. Шаги по товарам (количество, цена) уже развёрнуты по позициям
  и помечены `itemId` / `itemIndex`, номер строки подставлен в селектор.
- `warnings` и `ok: false` - **не повод останавливаться**: записать в лог. Останавливаться, только если конкретный обязательный шаг не может быть выполнен (7.4).
- Значения (`value`) уже готовы: отформатированный телефон, сумма, сопоставленное значение для `SELECT`. Ничего не пересчитывать.
  Исключение - `{{vars.имя}}`: подставить из своих переменных (раздел 8.3).
- `item.sku` и `cart[].sku` - **без приставки** нашего склада («Jam331 (OD)» → «Jam331»). Искать и сверять именно так.

### 7.2 Шаг

```json
{
  "id": 31, "name": "Номер ТТН", "action": "FILL",
  "selectorType": "CSS", "selector": "#ttn", "value": "20450000000001",
  "required": true, "waitAfterMs": 500, "timeoutMs": 10000,
  "waitBeforeMs": 0, "attempts": 3, "retryDelayMs": 2000,
  "fieldKey": null, "screenshot": "AFTER",
  "options": { "expect": { "type": "EXISTS", "selector": ".ttn-ok", "waitMs": 3000 } },
  "itemId": null, "itemIndex": null
}
```

| Поле | Как использовать |
|---|---|
| `selectorType` | `CSS` или `XPATH` |
| `selector` | где действовать. Дождаться **видимого** элемента до `timeoutMs` |
| `value` | значение для `FILL` / `SELECT` / `UPLOAD` (для `UPLOAD` - ссылка на файл) |
| `required` | `false` - если шаг не удался (все попытки), пропустить его молча |
| `waitBeforeMs` | пауза перед шагом (по умолчанию 0) |
| `timeoutMs` | сколько ждать элемент, в каждой попытке (по умолчанию 10000) |
| `attempts` | сколько раз пробовать выполнить шаг (по умолчанию 1) - раздел 7.2a |
| `retryDelayMs` | пауза между попытками (по умолчанию 1000) |
| `options.expect` | проверка успеха шага (формат `check`, раздел 8.2) - у любого действия, кроме блоков |
| `waitAfterMs` | пауза после успешного шага |
| `screenshot` | `NONE` / `BEFORE` / `AFTER` / `BOTH` - скриншот до / после шага (раздел 9) |
| `fieldKey` | для `READ`: что это за значение для сервиса |
| `options` | настройки действия (ниже) |
| `steps` | вложенные шаги - только у блоков |

### 7.2a Выполнение шага: пауза, попытки, проверка успеха

```text
run_step(step):
  substitute {{vars.*}}
  if step.screenshot in (BEFORE, BOTH): screenshot(phase=BEFORE)
  sleep(step.waitBeforeMs)
  for attempt in 1..step.attempts:
      ok = try:
          el = wait_visible(step.selector, step.timeoutMs)      # нет за timeoutMs - попытка не удалась
          do_action(el, step)                                    # FILL: очистить поле и ввести заново
          if step.options.expect: ok = wait_check(step.options.expect)   # ждёт до expect.waitMs
          else ok = true
      if ok: break
      if attempt < step.attempts:
          close_popups(); sleep(step.retryDelayMs)
  if not ok:
      if step.required: fail_step(step)       # template-mismatch + placement SITE_CHANGED (7.4)
      else: skip
  if step.screenshot in (AFTER, BOTH): screenshot(phase=AFTER)
  sleep(step.waitAfterMs)
```

- **Попытка не удалась**, если элемент не стал видимым за `timeoutMs`, действие упало (элемент перекрыт, не кликабелен,
  ввод не принят) или `options.expect` не стала верной за `expect.waitMs`.
- Перед следующей попыткой закрыть всплывающие окна (7.5) и подождать `retryDelayMs`.
- `attempts: 1` (по умолчанию) - одна попытка, плюс один повтор после закрытия окна, если элемент не найден (как в 7.4).
- Повтор `FILL` / `SELECT` вводит значение заново, повтор `READ` / `COUNT` / `VERIFY_CART` читает страницу заново (корзина могла догрузиться).
- У блоков (`REPEAT`, `IF`, `FOR_EACH_ITEM`) `attempts` и `expect` нет: несколько шагов повторяет блок `REPEAT`.
  Паузы `waitBeforeMs` / `waitAfterMs` у блока есть - см. 8 «Паузы блока».
- **Не повторять** нажатие, которое уже могло отправить заказ поставщику: если `expect` не выполнилась после кнопки
  «Оформить», сначала проверить, не появилась ли страница успеха. В шаблоне для такой кнопки обычно `attempts: 1`.

### 7.3 Действия

| `action` | Что сделать |
|---|---|
| `FILL` | очистить поле, ввести `value` (как человек: фокус, ввод, `change`/`blur`). Автодополнение (город, отделение): ввести, дождаться списка, выбрать совпадающий пункт. **`options.autocomplete: false`** - только ввести, подсказку **не выбирать** и неоднозначность не проверять: её выберет следующий шаг шаблона по точному условию (город по названию + типу + области) |
| `SELECT` | выбрать в `<select>` option с `value` (сначала по атрибуту value, потом по тексту). Кастомный список: открыть, кликнуть пункт с текстом `value` |
| `CLICK` | кликнуть элемент (прокрутить к нему) |
| `UPLOAD` | скачать файл по `value` и загрузить в `input[type=file]` |
| `CHECK` | отметить чекбокс / радио, если ещё не отмечен |
| `WAIT_FOR` | дождаться элемента (`timeoutMs`), ничего не делать |
| `READ` | прочитать текст элемента (для `input` - value), обрезать пробелы. `fieldKey: "supplierOrderId"` → номер заказа для `placement`; `fieldKey: "ttnNumber"` → ТТН для `/ttn`. `options.var` → сохранить в переменную |
| `COUNT` | число **видимых** элементов по селектору → переменная `options.var` (0, если нет ни одного; это не ошибка) |
| `VERIFY_CART` | сверка корзины (8.5) |
| `REPEAT`, `IF`, `FOR_EACH_ITEM` | блоки (раздел 8) |

### 7.4 Ошибки шагов

1. Шаг не удался во всех попытках (7.2a; при `attempts: 1` - элемент не найден за `timeoutMs`):
   - при `attempts: 1`: проверить окна из `plan.popups` (7.5), закрыть видимое и **повторить шаг один раз**;
   - не помогло: `required: false` → пропустить; `required: true` → скриншот → `template-mismatch` (`formId`, `selectorId`, `selector`, `pageUrl`, `message`) → `placement {success:false, reason:"SITE_CHANGED"}`.
2. У обязательного `FILL` / `SELECT` / `UPLOAD` значение `value: null` (нет данных в заявке) → `placement {success:false, reason:"OTHER", error:"Нет значения для «<name>»"}` до нажатия «Оформить».
3. Сайт не открылся / таймаут сети до оформления → `placement {success:false, retryable:true, reason:"OTHER"}`.
4. Неверный логин/пароль (остались на странице входа, видно сообщение об ошибке) → `DELETE /suppliers/:id/cookies`, `placement {success:false, reason:"AUTH_FAILED"}`.
5. Цена у поставщика другая / нет в наличии (видно на странице товара) → `unavailable`.
6. **Шаг с `options.failReason`** (шаг-остановка шаблона «ОШИБКА: …», обычно `WAIT_FOR #autoorder-stop-order`) не удался - это
   не поломка сайта, `template-mismatch` **не** слать:
   - `OUT_OF_STOCK` / `NOT_FOUND` / `PRICE_CHANGED` → скриншот → `POST /orders/:id/unavailable {"items": [{"itemId": <текущий товар>, "reason": <failReason>}]}`.
     Текущий товар - тот, для которого выполняется страница товара (`plan.search.items[]`) или блок `FOR_EACH_ITEM`.
     Если шаг не относится к конкретному товару - `placement {success:false, reason:<failReason, NOT_FOUND → OUT_OF_STOCK>, error:"<name шага>"}`;
   - `PAYMENT_METHOD_MISMATCH` на `WAIT_FOR #autoorder-stop-order` внутри `IF` с `when.payment` означает немедленную остановку. Условие проверяет сервис при построении плана. До действий с корзиной отправьте `placement {success:false, reason:"PAYMENT_METHOD_MISMATCH", retryable:false, error:"<name шага из плана>"}`. Не ждите появления элемента и не отправляйте template-mismatch.
   - `OTHER` → `placement {success:false, reason:"OTHER", error:"<name шага>"}`.
   Без `failReason` - как п. 1 (`template-mismatch` + `SITE_CHANGED`).

### 7.5 Всплывающие окна (`plan.popups`)

```json
{ "id": 2, "name": "Баннер акции", "selectorType": "CSS", "selector": "div.promo-modal", "closeSelector": "div.promo-modal .close", "closeKey": null, "pageTypes": [], "appearTimeoutMs": 3000, "waitAfterMs": 300 }
```
Окна страницы - те, у которых `pageTypes` пустой или содержит текущий `pageType`.

- **После открытия страницы** ждать окна до `appearTimeoutMs` (0 - только проверить, видно ли окно сейчас):
  опрашивать `selector` каждые 200-500 мс; появилось - закрыть. Все окна страницы ждать **одновременно**:
  общее ожидание не дольше самого большого `appearTimeoutMs`, закрытое окно из опроса убирается.
  Окно так и не появилось - не ошибка, выполнять шаги дальше.
- **Перед повтором неудавшегося шага** (7.2a, 7.4) - только проверить окна без ожидания (как при `appearTimeoutMs: 0`).
- **Закрыть:** кликнуть `closeSelector` (или нажать `closeKey`, напр. `Escape`), подождать `waitAfterMs`.
  Окно не закрылось → `template-mismatch` с `popupId` и продолжать по 7.4.

```text
wait_popups(page_popups):
  opened_at = now
  deadline = opened_at + max(p.appearTimeoutMs for p in page_popups, default 0)
  pending = page_popups
  loop:
      for p in pending where visible(p.selector): close(p); sleep(p.waitAfterMs); pending.remove(p)
      pending = [p for p in pending if now < opened_at + p.appearTimeoutMs]
      if not pending or now >= deadline: break
      sleep(300)
```

Поле `appearTimeoutMs` может отсутствовать в планах старых версий сервиса - считать `0`.

---

## 8. Блоки и переменные

Блок - шаг с вложенными `steps`. Вложенность до 4 уровней - выполнять рекурсивно одной функцией `run_steps(steps, ctx)`.

**Паузы блока.** У блока могут быть `waitBeforeMs` и `waitAfterMs` (по умолчанию 0). Они относятся ко всему блоку,
а не к каждому проходу:

```text
run_block(block):
  if block.action == IF and not check_passes(block): return      # условие ложно - без пауз
  if block.screenshot in (BEFORE, BOTH): screenshot(phase=BEFORE)
  sleep(block.waitBeforeMs)                  # один раз перед блоком
  REPEAT / IF / FOR_EACH_ITEM - как ниже (паузы вложенных шагов - в каждом проходе)
  if block.screenshot in (AFTER, BOTH): screenshot(phase=AFTER)
  sleep(block.waitAfterMs)                   # один раз после блока
```

Ошибка внутри блока прерывает его без `waitAfterMs` (как у обычного шага).

### 8.1 `REPEAT` - повтор

```json
{ "name": "Очистить корзину", "action": "REPEAT",
  "options": { "mode": "UNTIL", "check": { "type": "NOT_EXISTS", "selector": ".cart-item" }, "maxIterations": 50, "failOnLimit": true },
  "steps": [ { "name": "Удалить первый", "action": "CLICK", "selector": ".cart-item:first-child .remove", "waitAfterMs": 800 } ] }
```

| `mode` | Алгоритм |
|---|---|
| `TIMES` | `n = times` (число или строка `{{vars.x}}` → подставить и привести к целому; пусто/не число → 0). Выполнить `steps` `min(n, maxIterations)` раз |
| `WHILE` | пока `check` верна (проверять **перед** каждым проходом) - выполнить `steps` |
| `UNTIL` | выполнить `steps`, затем проверить `check`; верна - выйти (проверка **после** прохода) |

Лимит `maxIterations` (по умолчанию 20). Исчерпан, а условие не достигнуто: `failOnLimit: true` → ошибка шага
(`placement {success:false, reason:"SITE_CHANGED", error:"Блок «…»: условие не выполнилось за N повторов"}`); `false` - идти дальше.
Для `TIMES` лимит просто ограничивает число проходов.

Совет для удаления: после клика ждать, пока число элементов уменьшится (или `waitAfterMs`), иначе следующий проход кликнет тот же товар.

### 8.2 Проверка `check` (для `REPEAT` и `IF`)

```json
{ "type": "COUNT", "selectorType": "CSS", "selector": ".cart-item", "op": "gt", "value": 0 }
{ "type": "VAR", "var": "cartCount", "op": "eq", "value": 0 }
```

| `type` | Верна, если |
|---|---|
| `EXISTS` | виден хотя бы один элемент `selector` |
| `NOT_EXISTS` | не виден ни один |
| `COUNT` | `count(selector) op value` |
| `VAR` | `vars[var] op value` |

`waitMs` (по умолчанию 0): сколько ждать, пока условие станет верным. Проверять каждые 200-500 мс до `waitMs`;
0 - проверить один раз сразу. Так проверка «пропала загрузка» (`NOT_EXISTS` + `waitMs: 5000`) не ложится на медленный сайт.
Для `REPEAT WHILE` / `UNTIL` ожидание - в каждой проверке; для `IF` - один раз перед решением.

`op`: `eq`, `ne`, `gt`, `gte`, `lt`, `lte`, `contains`. Если оба операнда - числа (в т.ч. строки вида `"5"`, `"1 250,00"` после очистки) - сравнивать как числа,
иначе как строки без учёта регистра; `contains` - подстрока. Нет `op` - `eq`.

### 8.3 Переменные `vars`

- Хранить словарь `vars` на время задания (новое задание - пустой словарь).
- `READ` / `COUNT` с `options.var` записывают значение: `vars[options.var] = значение`.
- Перед выполнением каждого шага заменить все `{{vars.имя}}` на `vars[имя]` (нет переменной - пустая строка) в `value`, `selector`
  и во всех строках `options` (`times`, селекторы и `value` в `expect` / `check`). Остальные `{{…}}` сервис уже подставил, в том числе в `options`.
- `options.report: true` → значение надо передать сервису: добавить в `reported_vars` и отправить в ближайшем `heartbeat` и в `placement` (`vars`).
  Имена - латиница, цифры, `_`, с буквы, до 40 символов; значения - строка (до 2000), число, `true/false`, `null`; не больше 50 штук.
- Особые имена, которые понимает сервис: `paymentDetails` / `requisites` - реквизиты для оплаты, `paymentAmount` / `amount` - сумма.
  При оплате поставщику по реквизитам они попадут в тикет «Оплатить поставщику».

### 8.4 `IF` - условие

```json
{ "name": "Проверить промокод", "action": "IF",
  "options": { "check": { "type": "EXISTS", "selector": ".promo-error" } },
  "steps": [ { "name": "Убрать промокод", "action": "CLICK", "selector": ".promo-remove" } ] }
```
Условие `when` (служба доставки, способ оплаты, оплата поставщику) **проверяет сервис**: в план такие блоки приходят уже раскрытыми
(шаги на месте блока) или не приходят вообще. В плане `IF` остаётся только с `check` - проверить и, если верна, выполнить `steps`. Неверна - пропустить блок.
Если `check` нет (бывает при раскрытии) - просто выполнить `steps`.

### 8.5 `FOR_EACH_ITEM` - для каждого товара

```json
{ "name": "Цены продажи", "action": "FOR_EACH_ITEM", "selector": ".cart-item",
  "options": { "match": "SKU", "matchSelector": ".item-sku" },
  "items": [
    { "itemId": 7, "index": 1, "sku": "AB-1", "name": "Кросівки", "variant": "42", "quantity": 2, "price": "1250.00",
      "steps": [ { "name": "Цена продажи", "action": "FILL", "selector": "input.sale-price", "value": "1250", … } ] }
  ] }
```
Значения для каждого товара уже подставлены в его `steps`. Для каждого `items[i]`:
1. Найти **строку** товара среди элементов `selector`:
   - `match: "SKU"` - строка, в которой текст `matchSelector` (если пусто - весь текст строки) содержит `sku` (без учёта регистра и пробелов по краям);
   - `match: "NAME"` - то же по `name`;
   - `match: "INDEX"` - строка с номером `index` (с 1).
2. Выполнить `steps` товара **внутри этой строки**: селекторы шагов искать относительно строки.
3. Строка не найдена → это ошибка состава корзины: `placement {success:false, reason:"CART_MISMATCH", error:"В корзине нет «<name>» (<sku>)"}`.

Если `selector` пустой - строку не искать, селекторы шагов глобальные (номер строки обычно уже в них).
Если у товара `sku: null` при `match: "SKU"` - искать по `name` (в плане будет предупреждение).
Параллельно со вводом цен проверять лишние строки, если дальше в плане есть `VERIFY_CART` - он это и сделает.

### 8.6 `VERIFY_CART` - сверка корзины

```json
{ "name": "Сверка корзины", "action": "VERIFY_CART", "selector": ".cart-item",
  "options": { "matchBy": "SKU", "skuSelector": ".item-sku", "nameSelector": ".item-name", "qtySelector": "input.qty", "checkQuantity": true, "failOnExtra": true },
  "expected": [ { "itemId": 7, "sku": "AB-1", "name": "Кросівки", "variant": "42", "quantity": 2 } ] }
```
1. Собрать строки корзины (`selector`); в каждой прочитать артикул (`skuSelector`), название (`nameSelector`), количество (`qtySelector`: value у input, иначе **первое число** в тексте: «2 шт × 1 197.00 ₴» → 2).
2. Каждому `expected` найти строку: `matchBy: "SKU"` - равенство артикулов (без учёта регистра, пробелы по краям; если у строки артикул пустой - по вхождению в текст строки);
   `"NAME"` - название строки содержит `expected.name`. У `expected` нет `sku` - сверять по названию.
3. Ошибки: товара из заказа нет; строк больше, чем товаров заказа, и `failOnExtra: true` (лишний товар); `checkQuantity: true` и количество не равно `quantity`.
4. Есть ошибки → скриншот → `placement {success:false, reason:"CART_MISMATCH", error:"<что не совпало, по каждой позиции>", screenshotKey}`. **Заказ не оформлять.**
5. Всё совпало - идти дальше.

Если в одной строке несколько одинаковых товаров с разными вариантами - сравнивать и `variant` (если виден в тексте строки).

---

## 9. Скриншоты

- По шагу: `screenshot: BEFORE` - снять до действия, `AFTER` - после действия и `waitAfterMs`, `BOTH` - оба.
- При любой ошибке задания - скриншот текущей страницы (обязательно).
- Загрузка: `POST /api/files` с `kind=SCREENSHOT`, `orderId`, `step` («Страница → шаг»), `phase` (`BEFORE` / `AFTER` / `ERROR`)
  и заголовком `X-Claim-Token`. PNG или JPEG (лучше JPEG 70-80%, до 15 МБ).
- Скриншоты шагов загружать сразу (не держать в памяти). Скриншот ошибки: загрузить с `phase: ERROR` и передать его `key` в
  `screenshotKey` отчёта об ошибке / `template-mismatch` / `unavailable` (тогда он попадёт и в тикет).
- Старые скриншоты удаляет ротация на сервере (настройки панели) - исполнитель ничего не чистит.
- На скриншоте не должно быть открытого пароля (поле пароля обычно маскировано - не делать скриншот после показа пароля).

---

## 10. ТТН поставщика (`WAITING_TTN`)

Когда `ttnMode = SUPPLIER_TTN`, поставщик сам создаёт ТТН. После успешного `placement` задание в `WAITING_TTN`:
1. Если в шаблоне есть страница `pageType: "TTN"` - выполнять её шаги: она открывает заказ в кабинете и читает номер (`READ` с `fieldKey: "ttnNumber"`).
2. Если номера ещё нет - повторять проверку раз в 2-5 мин, продолжая heartbeat. Сервис ждёт до 30 мин (`TTN_TIMEOUT_MIN`), потом `FAILED` (`TTN_TIMEOUT`).
   Если у поставщика есть шаблон **«Ожидание ТТН»**, ждать в задании не нужно: сервис ждёт `ttnWaitHours` (по умолчанию 72 ч)
   и сам выдаёт проверки ТТН (раздел 10a).
   (Или отпустить задание и вернуться позже: `GET /orders?taskStatus=WAITING_TTN&supplierId=…`, пока `claimToken` хранится.)
3. Номер есть → (по желанию скачать PDF ТТН поставщика → `POST /ttn-file`) → `POST /ttn {deliveryNumber}`.
   Номер проверяется: латиница и цифры, не меньше 8 цифр (пробелы и дефисы убираются). Текст из ячейки («Не готова», «Очікує»)
   → **400**: ТТН ещё нет, ждать дальше.
4. Ответ `TTN_RECEIVED` → раздел 11, `COMPLETED` → готово.

Если `ttnMode = OWN_TTN` - номер (и PDF, если `ttnFileRequired`) **наш**: он уже в значениях шагов оформления (`ttn.number`, `UPLOAD` с `ttn.fileUrl`). `/ttn` не вызывать.

## 10a. Проверки у поставщика: статус заказа и ТТН (`/api/checks`)

Проверка - не задание: после оформления исполнитель открывает кабинет поставщика по **шаблону мониторинга**, находит заказ
по номеру у поставщика (`{{order.supplierOrderId}}` уже подставлен в план) и читает одно поле. Статус задания проверка
не меняет, у неё своя блокировка (`checkToken`), heartbeat не нужен.

Если у поставщика включён мониторинг через его API (блок «API поставщика» в панели), статус и ТТН сервис проверяет сам:
проверки такого поставщика `/api/checks/claim` не выдаёт. Исполнителю ничего менять не нужно.

| Вид (`kind`) | Шаблон у поставщика | Что прочитать | Когда сервис выдаёт |
|---|---|---|---|
| `TTN` | «Ожидание ТТН» | `READ` с `fieldKey: "ttnNumber"` | задание ждёт ТТН (`WAITING_TTN`), раз в `ttnCheckIntervalMin` (30 мин) |
| `STATUS` | «Статус заказа» | `READ` с `fieldKey: "supplierStatus"` - текст статуса как на сайте | заказ размещён, раз в `statusCheckIntervalMin` (60 мин) в течение `statusCheckDays` (14 дн.), пока статус не конечный и заказ не отменён |

```text
loop (между заданиями или отдельным потоком):
  r = POST /api/checks/claim {supplierId?, kind?}      # 204 - проверок нет
  # r: {checkId, orderId, crmId, kind, checkToken, order: {supplierOrderId, supplierStatus, ...}, plan}
  выполнить r.plan так же, как план оформления (вход, окна, шаги, блоки, {{vars.*}})
  fields = {}
  READ fieldKey supplierStatus → fields.supplierStatus;  READ fieldKey ttnNumber → fields.ttnNumber
  POST /api/checks/{orderId}/result {checkToken, success: true, fields}
  # не удалось (нет таблицы, не вошли) → {checkToken, success: false, error, screenshotKey}
```

- Первыми выдаются проверки ТТН (нужны для отправки), потом статуса. `supplierId` / `kind` в claim - взять только их.
- Следующая проверка этого заказа планируется **при выдаче**: пропавший исполнитель не блокирует заказ, блокировка снимается
  через `TASK_LOCK_TIMEOUT_MIN` (15 мин).
- `fields.ttnNumber` - ТТН ставится в задание (как `POST /orders/:id/ttn`): уходит в CRM, задание переходит дальше.
  Можно прислать `carrier` (`novaposhta`, `ukrposhta`, `meest`, `rozetka_delivery`). Шаблон статуса тоже может прочитать ТТН.
- `fields.supplierStatus` - сервис сравнивает статус без регистра, лишних пробелов и точки в конце; новый статус добавляется
  в список поставщика, сопоставление (статус CRM, отмена, конечный) делает оператор в панели. Ответ: `applied` -
  что сделано (`ttn`, `status`, `crm-status`, `canceled`).
- Ничего не нашли (ТТН ещё нет) - это успех: `success: true` без `fields.ttnNumber`.
- `success: false` - один тикет на поставщика и вид проверки (не засыпает тикетами при сломанном шаблоне).
- `409` - проверка уже закрыта или взята другим (чужой `checkToken`): бросить её.
- Ключу нужно право `orders:write`.

## 11. Маркетплейс (`TTN_RECEIVED`)

Задание с «Авто ТТН» (`setupTransportNumber: true`) после получения ТТН нужно отметить на маркетплейсе.
Номер - `deliveryNumber` задания. Выполнить шаги маркетплейса (если описаны в шаблоне - по плану) → `POST /marketplace {success:true}`
или `{success:false, error, screenshotKey}`. Heartbeat - и на этом этапе (без него через 15 мин будет тикет).

---

## 12. Оплата поставщику

`plan.supplierPayment.mode`:
- `NONE` - при заказе не платим (наложенный платёж и т.п.);
- `BALANCE` - списать с баланса в кабинете поставщика (шаги в шаблоне внутри `IF` с `when.supplierPayment: ["BALANCE"]`, сервис их уже включил);
- `REQUISITES` - оплата по реквизитам: прочитать реквизиты и сумму (`READ` с `options.var: "paymentDetails"` / `"paymentAmount"`, `report: true`)
  и передать в `placement.vars`. Сервис создаст тикет «Оплатить поставщику» с реквизитами и заметкой `supplierPayment.note`.

Исполнитель не платит деньги сам, кроме случая, когда шаблон явно описывает оплату с баланса.

## 12a. Баланс кабинета и списание

`plan.trackBalance: true` - у поставщика включён учёт баланса. Тогда:
- шаблон обычно содержит `READ` с `options.var: "balance"` (баланс) и `"charged"` (списано за заказ), оба с `report: true` -
  достаточно передать переменные как обычно (`heartbeat.vars`, `placement.vars`);
- или явно: `heartbeat {balance}` (баланс до оформления), `placement {charged, balance}` (после оформления);
- суммы можно слать как прочитаны с сайта («1 250,50 грн», «-250.00») - сервис разберёт;
- вне задания (например, исполнитель проверил баланс после входа): `PUT /api/suppliers/:id/balance {balance}`.
Баланс виден на странице поставщиков, списание - в колонке «Списано» списка заданий.

---

## 13. Чек-лист перед запуском

- [ ] `whoami` возвращает ключ с нужными scopes.
- [ ] `claimToken` передаётся во всех запросах по заданию (заголовок `X-Claim-Token`).
- [ ] Heartbeat идёт в фоне всё время работы с заданием (и пока ждём ТТН / ставим на маркетплейс), с `step`.
- [ ] Сетевая ошибка при отчёте → повтор того же отчёта, а не повтор оформления.
- [ ] `409` → немедленно бросить задание.
- [ ] После клика «Оформить» никаких `retryable: true`.
- [ ] Шаги выполняются строго по порядку плана, без своих допущений о сайте.
- [ ] Пауза перед шагом, попытки с паузой между ними и проверка успеха `options.expect` (7.2a); ожидание `waitMs` в проверках (8.2).
- [ ] Паузы `waitBeforeMs` / `waitAfterMs` у блоков - один раз до и после всего блока (8).
- [ ] Поддержаны все действия и блоки, рекурсивно, с `{{vars.*}}`.
- [ ] Всплывающие окна закрываются по `plan.popups`; после открытия страницы окна ждутся до `appearTimeoutMs` (7.5).
- [ ] Скриншоты по `screenshot` шага и при каждой ошибке, загрузка через `/files` с `orderId`, `step`, `phase`.
- [ ] При `plan.trackBalance` - баланс и списание переданы (переменные `balance` / `charged` или поля отчёта).
- [ ] Пароль и cookies не пишутся в лог.
- [ ] Каждый поток - свой браузер/профиль и своё задание.
- [ ] Проверки у поставщика (`/api/checks`): план выполняется так же, как план оформления; результат с `checkToken` (10a).

## 14. Как проверить

1. В панели: карточка задания → кнопка **«План для исполнителя»** - ровно тот план, который он получит (JSON целиком; кнопка «Копировать план» копирует его одним нажатием). Сценарий шаблона целиком копируется кнопкой **«Копировать сценарий»** на странице шаблона поставщика.
2. Создать тестовую заявку в CRM с «Автозамовлення», дождаться задания `NEW`.
3. Запустить скрипт с `THREADS=1`, проследить в карточке задания: блок «Исполнитель» (текущий шаг и переменные), журнал, тикеты.
4. Проверить ошибки: удалить селектор на тестовом шаблоне (ожидается тикет «Изменился сайт поставщика»), убрать товар у поставщика (`unavailable`),
   добавить лишний товар в корзину (`CART_MISMATCH`).
5. После обновления скрипта администратор включает `CLAIM_TOKEN_REQUIRED=true` - отчёты без токена будут отклоняться.

## 15. Справочник

**`failReason` задания:** `AUTH_FAILED`, `SITE_CHANGED`, `PRICE_CHANGED`, `OUT_OF_STOCK`, `CART_MISMATCH`, `PAYMENT_METHOD_MISMATCH`, `OTHER`,
`NO_RESPONSE` (нет heartbeat), `TTN_TIMEOUT` (не прислали ТТН за `TTN_TIMEOUT_MIN` или, с шаблоном «Ожидание ТТН», за `ttnWaitHours`), `MARKETPLACE_FAILED`.

**Пауза поставщика:** после N ошибок оформления подряд (настройка поставщика) или вручную сервис перестаёт выдавать задания
этого поставщика - `POST /orders/claim` просто их не возвращает. Скрипту ничего делать не нужно.

**Комментарий поставщику** (`supplier.comment`, `plan.comment`) может чередоваться по вариантам из карточки поставщика -
сервис подставляет готовый текст, повтор того же задания получает тот же вариант.

**Источники значений шаблона** (сервис подставляет сам, исполнитель получает готовый `value`): `recipient.*` (ФИО, телефон),
`delivery.*` (город, отделение, адрес, служба, способ), `payment.*`, `order.*` (номер, суммы, комментарий), `item.*` (артикул без приставки, название,
количество, цена продажи и сумма позиции - уже со скидкой из CRM), `ttn.*` (номер, ссылка на PDF), `credentials.*`, `supplier.*`. Полный список с описанием - `GET /api/templates/meta`.

**Где смотреть:** `docs/API.md` - все эндпоинты; панель → Документация → «Шаблоны» - как устроены шаблоны и блоки, с примерами.
