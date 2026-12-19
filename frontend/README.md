# AutoOrder - панель управления

Веб-панель для сервиса автозаказа: задания, поставщики и их шаблоны, тикеты, SalesDrive CRM, настройки, API-ключи, пользователи, личный кабинет с 2FA.

**Стек:** React 19 · Vite 8 · TypeScript (strict) · Mantine 9 (+ modals, notifications, dates, form) · mantine-datatable · TanStack React Query 5 · axios · react-router 8 · zod 4.

## Быстрый старт

```bash
npm install
cp .env.example .env          # при необходимости поправьте VITE_PROXY_TARGET
npm run dev                   # http://localhost:5173
```

Бэкенд должен работать на адресе из `VITE_PROXY_TARGET` (по умолчанию `http://localhost:3000`). Первого администратора создайте на бэкенде: `npm run user:create-admin -- email login`.

| Скрипт | Что делает |
|---|---|
| `npm run dev` | dev-сервер с HMR и прокси `/api/` → бэкенд |
| `npm run build` | проверка типов + production-сборка в `dist/` |
| `npm run preview` | локальный просмотр собранного `dist/` |
| `npm run typecheck` | только проверка типов |
| `npm run lint` | ESLint (typescript-eslint, react-hooks) |
| `npm run test` | unit-тесты (vitest) |
| `npm run format` | Prettier |

## Как устроена авторизация

- **Access-токен** (JWT, 15 мин) хранится **только в памяти** (`src/api/token-store.ts`), не в localStorage - XSS не сможет его украсть «на потом».
- **Refresh-токен** - в httpOnly-cookie `ao_rt` (путь `/api/auth`), JS её не видит. При загрузке страницы панель вызывает `POST /auth/refresh` и восстанавливает сессию.
- **Обновление токена** (`src/api/http.ts`): получили 401 → один refresh на все параллельные запросы (single-flight) → повтор исходного запроса. Между вкладками refresh выстраивается в очередь через Web Locks: refresh-токен ротируется, и одновременное обновление из двух вкладок сервер принял бы за кражу.
- **Выход/вход синхронизируются между вкладками** через `BroadcastChannel`.
- **2FA (TOTP)**: при входе второй шаг с кодом; в кабинете - включение по QR (рисуется в браузере, секрет никуда не уходит) и отключение по паролю + коду. Сервер при включении/отключении 2FA, смене пароля и «выйти везде» завершает **все** сессии - панель после этого отправляет на страницу входа.

## Production

Панель - статические файлы. Удобнее всего отдавать их тем же nginx, что проксирует API: тогда панель и API на одном origin, cookie работает без CORS.

```bash
npm ci && npm run build      # результат - dist/
```

Пример конфигурации - [`deploy/nginx.conf.example`](deploy/nginx.conf.example). Важно:

- `location /api/` - **со слешем**, иначе под прокси попадёт страница панели `/api-keys`;
- для SPA нужен `try_files … /index.html` - иначе F5 на `/orders/5` даст 404;
- `index.html` не кэшировать, `assets/*` (с хэшем в имени) - кэшировать надолго;
- на бэкенде за HTTPS: `COOKIE_SECURE=true`, `TRUST_PROXY` по документации бэкенда.

Если панель всё же на другом домене, чем API: укажите `VITE_API_URL=https://api.example.com/api` при сборке, на бэкенде `CORS_ORIGIN=https://panel.example.com` и `COOKIE_SECURE=true` (cookie станет `SameSite=None; Secure`).

## Структура

```
src/
  main.tsx                 точка входа, подключение стилей
  app/                     провайдеры, роутер, QueryClient
  theme/                   тема Mantine (палитра, тени, defaultProps) и глобальные стили
  api/
    http.ts                axios + интерцепторы (токен, refresh, повтор)
    token-store.ts         access-токен в памяти
    services.ts            функции API по доменам (только HTTP, без React)
    query-keys.ts          фабрика ключей React Query
    types.ts               типы ответов API
  features/<раздел>/       страницы и компоненты раздела (auth, orders, suppliers, crm, …)
  components/              общий UI: макет, PageHeader, бейджи, сетка «подпись-значение»
  lib/                     форматирование, подписи enum, ошибки, уведомления, валидация
  pages/                   404, «нет доступа», ошибка маршрута
```

## Документация в панели

Раздел «Документация» (`/docs`): руководство по шаблонам поставщиков (`features/docs/TemplateGuide.tsx`),
полный пример шаблона и справочник значений. Справочник берётся с сервера (`GET /api/templates/meta`), поэтому всегда актуален.
Пример - копия `backend/docs/supplier-template.example.json` (`features/docs/template-example.json`):
**при изменении примера в бэкенде скопируйте файл и сюда.** Тот же пример можно выбрать в редакторе нового шаблона:
«Начать с» → «Полный пример из документации».

## Соглашения

- **Данные с сервера - только через React Query.** Никаких `useEffect + fetch + useState`. Ключи - из `qk` (`query-keys.ts`); после мутации инвалидируем ветку (`qk.orders.all`), а не конкретные запросы.
- **Уведомления мутаций - через `meta`:** `meta: { successMessage: '…' }`; ошибки показываются глобально (`app/query-client.ts`). Если ошибку показывает сама форма - `meta: { silentError: true }`.
- **Ошибки валидации сервера → поля формы:** `form.setErrors(getFieldErrors(error))`.
- **Подписи и цвета статусов - только из `lib/labels.ts`**, чтобы бейджи, фильтры и селекты не расходились.
- **Фильтры таблиц - в URL** (`useUrlParams`): ссылку можно отправить, F5 и «назад» сохраняют выбор.
- **Модалки действий** - компонент-форма + `modals.open()` (см. `features/orders/order-modals.tsx`); `ModalsProvider` стоит внутри роутера, поэтому в модалках работают `useNavigate`, `useAuth`, React Query.
- **Права:** кнопки ADMIN-действий скрыты для оператора, страницы «API-ключи» и «Пользователи» закрыты `RequireRole`. Это удобство, а не защита - права всё равно проверяет сервер.
- Комментарии в коде - на русском.
