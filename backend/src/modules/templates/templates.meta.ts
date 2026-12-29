// Справочники конструктора шаблонов - отдаются фронту (GET /api/templates/meta)

export const PAGE_TYPES = {
  LOGIN: 'Вход в кабинет поставщика',
  SEARCH: 'Поиск товара',
  PRODUCT: 'Карточка товара (выбор варианта, количество, в корзину) - повторяется для каждого товара',
  CART: 'Корзина',
  CHECKOUT: 'Оформление заказа',
  SUCCESS: 'Заказ оформлен - прочитать номер заказа у поставщика',
  TTN: 'Где поставщик показывает свою ТТН (режим «ТТН создаёт поставщик»)',
  OTHER: 'Другое'
} as const;

export const ACTIONS = {
  FILL: 'Ввести текст',
  SELECT: 'Выбрать значение в списке',
  CLICK: 'Нажать',
  UPLOAD: 'Загрузить файл (PDF ТТН)',
  CHECK: 'Отметить чекбокс / радио',
  WAIT_FOR: 'Дождаться появления элемента',
  READ: 'Прочитать значение: в сервис (fieldKey: номер заказа, ТТН поставщика) и/или в переменную (options.var)',
  COUNT: 'Посчитать элементы по селектору и сохранить в переменную (options.var)',
  REPEAT: 'Блок: повторить вложенные шаги - N раз, пока или до тех пор, пока выполняется проверка (с лимитом)',
  IF: 'Блок: выполнить вложенные шаги при условии - служба доставки, способ оплаты, оплата поставщику или проверка на странице',
  FOR_EACH_ITEM: 'Блок: вложенные шаги для каждого товара заказа (в строке корзины этого товара)',
  VERIFY_CART: 'Сверить корзину с заказом: те же товары, без лишних (и количество - по желанию)'
} as const;

/** Скриншот шага: до / после выполнения */
export const SCREENSHOTS = {
  NONE: 'Без скриншота',
  BEFORE: 'До выполнения шага',
  AFTER: 'После выполнения шага',
  BOTH: 'До и после'
} as const;

export const CONDITIONS = {
  ALWAYS: 'Всегда',
  OWN_TTN: 'Отправка по нашей ТТН (номер)',
  OWN_TTN_FILE: 'Отправка по нашей ТТН и поставщику нужен PDF',
  SUPPLIER_TTN: 'ТТН создаёт поставщик (вводим адрес получателя)'
} as const;

export type ValueSourceDef = { label: string; scope: 'order' | 'item' | 'credentials'; example?: string };

export const VALUE_SOURCES: Record<string, ValueSourceDef> = {
  'recipient.fullName': { label: 'ФИО получателя', scope: 'order', example: 'Петренко Іван Олегович' },
  'recipient.lastName': { label: 'Фамилия', scope: 'order', example: 'Петренко' },
  'recipient.firstName': { label: 'Имя', scope: 'order', example: 'Іван' },
  'recipient.middleName': { label: 'Отчество', scope: 'order', example: 'Олегович' },
  'recipient.phone': {
    label: 'Телефон (options.format: international 380…, plus +380…, local 0…)',
    scope: 'order',
    example: '0501234567'
  },
  'recipient.phoneLocal': { label: 'Телефон 0… - готовый вид для адресов и текста ({{…}}), без options', scope: 'order', example: '0501234567' },
  'recipient.phoneIntl': { label: 'Телефон 380… - готовый вид для адресов и текста ({{…}}), без options', scope: 'order', example: '380501234567' },
  'date.today': {
    label: 'Сегодня, ГГГГ-ММ-ДД по Киеву (на момент выдачи задания) - напр. для фильтра заказов по дате',
    scope: 'order',
    example: '2026-12-18'
  },
  'date.tomorrow': {
    label: 'Завтра, ГГГГ-ММ-ДД по Киеву - конец диапазона дат: заказ, оформленный около полуночи, найдётся',
    scope: 'order',
    example: '2026-12-19'
  },
  'date.yesterday': { label: 'Вчера, ГГГГ-ММ-ДД по Киеву', scope: 'order', example: '2026-12-17' },
  'delivery.provider': { label: 'Служба доставки (novaposhta, ukrposhta…)', scope: 'order' },
  'delivery.city': { label: 'Город', scope: 'order', example: 'Київ' },
  'delivery.branch': { label: 'Отделение / почтомат', scope: 'order', example: '12' },
  'delivery.address': { label: 'Адрес (курьер) целиком: «вул. Садова, 98а, кв. 4»', scope: 'order' },
  'delivery.branchName': {
    label: 'Название отделения / пункта из справочника Новой почты (как в списках на сайтах) - по нему выбор, в т.ч. пункта без номера',
    scope: 'order',
    example: 'Пункт №931 (до 10 кг): вул. Петропавлівська, 22 (АЗК БРСМ)'
  },
  'delivery.branchPrefix': {
    label: 'Устарело, лучше delivery.branchNameMatch. Начало названия отделения до кавычки / апострофа - для XPath starts-with',
    scope: 'order',
    example: 'Пункт №931 (до 10 кг): вул. Петропавлівська, 22 (АЗК БРСМ)'
  },
  'delivery.cityLabel': {
    label: 'Город из справочника Новой почты по коду из заявки, как в списках на сайтах - точный выбор, в т.ч. сёл-тёзок',
    scope: 'order',
    example: 'Томилівка (село) Київська область'
  },
  'delivery.cityLabelPrefix': {
    label: 'Устарело, лучше delivery.cityLabelMatch: у «Кам\'янське» остаётся «Кам» и подходит и другой город. Начало строки города до апострофа',
    scope: 'order',
    example: 'Київ (місто) Київська область'
  },
  'delivery.cityLabelMatch': {
    label:
      'Готовое условие XPath для строки города: начинается с названия, содержит тип «(село)» и область из справочника НП - так различаются тёзки, даже если сайт пишет «Десна (Вінницька обл.) (селище міського типу) …». В квадратные скобки без кавычек: [{{delivery.cityLabelMatch}}]. Апостроф учитывается; нет города - ничего не найдёт',
    scope: 'order',
    example: "(T = 'Десна' or starts-with(T, 'Десна ')) and contains(T, '(селище міського типу)') and contains(T, 'Вінницька'), где T - текст строки"
  },
  'delivery.branchNameMatch': {
    label: 'Готовое условие XPath: текст начинается с названия отделения из справочника НП. [{{delivery.branchNameMatch}}], без кавычек',
    scope: 'order',
    example: "starts-with(translate(normalize-space(.), \"’ʼ‘`ʹ′\", \"''''''\"), 'Відділення №1: вул. Пирогівський шлях, 135')"
  },
  'delivery.cityMatch': {
    label: 'Готовое условие XPath: текст содержит город из заявки (выбор по названию). [{{delivery.cityMatch}}], без кавычек',
    scope: 'order',
    example: "contains(translate(normalize-space(.), \"’ʼ‘`ʹ′\", \"''''''\"), 'Київ')"
  },
  'delivery.branchRef': { label: 'Код отделения Новой почты (Ref)', scope: 'order', example: '12f609f5-f6f3-11ec-9eb1-d4f5ef0df2b8' },
  'delivery.cityRef': { label: 'Код города Новой почты (Ref)', scope: 'order', example: '8d5a980d-391c-11dd-90d9-001a92567626' },
  'delivery.kind': { label: 'Вид доставки: BRANCH - отделение, DOORS - адрес (курьер), POSTOMAT - почтомат', scope: 'order', example: 'DOORS' },
  'delivery.street': { label: 'Улица (адресная доставка)', scope: 'order', example: 'вул. 10-а Садова' },
  'delivery.house': { label: 'Дом (адресная доставка)', scope: 'order', example: '983а' },
  'delivery.streetName': { label: 'Улица без типа (без «вул.», «просп.»…) - для поиска улицы в списке', scope: 'order', example: '10-а Садова' },
  'delivery.houseSuffix': {
    label: 'Не цифровая часть дома («а» в 98а, «/2» в 12/2); пусто - дом только цифрами. Для when.filled: поле «дом» только для цифр',
    scope: 'order',
    example: 'а'
  },
  'delivery.postIndex': { label: 'Почтовый индекс (Укрпочта): из заявки или пятизначный номер отделения', scope: 'order', example: '01001' },
  'delivery.flat': { label: 'Квартира (адресная доставка)', scope: 'order', example: '4' },
  'ttn.number': { label: 'Номер нашей ТТН', scope: 'order', example: '20450000000001' },
  'ttn.fileUrl': { label: 'Ссылка на PDF ТТН (для UPLOAD)', scope: 'order' },
  'order.site': { label: 'Название сайта из общего справочника SalesDrive', scope: 'order', example: 'Магазин' },
  'order.marketplace': { label: 'Маркетплейс сайта по общему сопоставлению', scope: 'order', example: 'Rozetka' },
  'marketplace.name': { label: 'Маркетплейс при акционной доставке по ТТН поставщика', scope: 'order', example: 'Prom' },
  'marketplace.externalId': { label: 'Номер заказа на маркетплейсе из CRM', scope: 'order', example: '001234' },
  'marketplace.error': { label: 'Причина остановки при неполных данных акционной доставки', scope: 'order' },
  'order.crmId': { label: 'Номер заявки в CRM', scope: 'order', example: '1001' },
  'order.taskId': { label: 'ID задания в сервисе', scope: 'order' },
  'order.supplierOrderId': { label: 'Номер заказа у поставщика (прочитан при оформлении) - для поиска в мониторинге', scope: 'order', example: '12345' },
  'order.comment': { label: 'Комментарий из CRM', scope: 'order' },
  'order.supplierComment': {
    label: 'Комментарий для поставщика из CRM (SALESDRIVE_FIELD_SUPPLIER_COMMENT). Заполнен - supplier.comment берёт его вместо вариантов и шаблона',
    scope: 'order'
  },
  'order.itemsTotal': { label: 'Сумма товарных строк с учётом скидок, без доставки и вычета предоплаты', scope: 'order', example: '1650.00' },
  'order.itemsCount': { label: 'Количество строк товаров в задании', scope: 'order', example: '2' },
  'order.paymentAmount': { label: 'Сумма заказа (options.format: int / comma)', scope: 'order', example: '1500.00' },
  'order.prepaymentAmount': { label: 'Предоплата (options.format: int / comma)', scope: 'order', example: '200.00' },
  'order.codAmount': { label: 'Наложенный платёж: сумма − предоплата (options.format: int / comma)', scope: 'order', example: '1300.00' },
  'supplier.comment': {
    label: 'Комментарий для поставщика: из CRM (колонка «Коментар для постачальника»), иначе вариант по кругу или комментарий шаблона',
    scope: 'order'
  },
  'supplier.paymentMode': { label: 'Оплата поставщику: NONE / BALANCE / REQUISITES (настройка поставщика)', scope: 'order', example: 'BALANCE' },
  'supplier.paymentNote': { label: 'Оплата поставщику: реквизиты / заметка (настройка поставщика)', scope: 'order' },
  'delivery.method': { label: 'Способ доставки - название из CRM', scope: 'order', example: 'Нова Пошта' },
  'delivery.methodId': { label: 'Способ доставки - ID в CRM', scope: 'order', example: '1' },
  'payment.method': { label: 'Способ оплаты - название из CRM', scope: 'order', example: 'Накладений платіж' },
  'payment.methodId': { label: 'Способ оплаты - ID в CRM', scope: 'order', example: '3' },
  'search.query': { label: 'Поиск: запрос по товару (по шаблону запроса, по умолчанию артикул)', scope: 'item', example: 'SH-1' },
  'search.url': { label: 'Поиск: ссылка на результаты (по шаблону URL поиска)', scope: 'item' },
  'item.name': { label: 'Товар: название', scope: 'item' },
  'item.sku': {
    label: 'Товар: артикул для поиска у поставщика (верный из базы товаров, иначе из CRM; без приставки поставщика, напр. «(OD)»)',
    scope: 'item',
    example: 'Jam331'
  },
  'item.skuXPath': { label: 'Артикул поставщика как литерал XPath со встроенными кавычками', scope: 'item' },
  'item.crmSku': { label: 'Товар: артикул как в CRM (без уточнения по базе товаров)', scope: 'item' },
  'item.model': { label: 'Товар: модель (из базы товаров, иначе из каталога)', scope: 'item' },
  'item.variant': { label: 'Товар: вариант (цвет, размер, комплектация)', scope: 'item' },
  'item.index': { label: 'Товар: номер позиции в заказе (1, 2, 3…) - для селектора строки: tr:nth-child({{item.index}})', scope: 'item', example: '1' },
  'item.quantity': { label: 'Товар: количество', scope: 'item', example: '2' },
  'item.price': { label: 'Товар: цена продажи за 1 шт. со скидкой = сумма со скидкой / количество (options.format: int / comma)', scope: 'item', example: '1250.00' },
  'item.total': { label: 'Товар: сумма позиции со скидкой, как «Сумма со скидкой» в CRM (без скидки = цена × количество; options.format: int / comma)', scope: 'item', example: '2500.00' },
  'item.basePrice': { label: 'Товар: цена за 1 шт. из CRM без скидки (options.format: int / comma)', scope: 'item', example: '1300.00' },
  'item.discount': { label: 'Товар: скидка на позицию в деньгах (отрицательная - наценка; options.format: int / comma)', scope: 'item', example: '100.00' },
  'credentials.login': { label: 'Логин кабинета поставщика', scope: 'credentials' },
  'credentials.password': { label: 'Пароль кабинета поставщика', scope: 'credentials' }
};

/** Денежные источники: формат задаётся options.format - int (1250), comma (1250,00); по умолчанию 1250.00 */
export const MONEY_SOURCES = new Set(['item.price', 'item.total', 'item.basePrice', 'item.discount', 'order.itemsTotal', 'order.paymentAmount', 'order.prepaymentAmount', 'order.codAmount']);

export const TEMPLATE_VAR_RE = /\{\{\s*([a-zA-Z]+\.[a-zA-Z][a-zA-Z0-9_]*)\s*\}\}/g;

/** {{vars.имя}} - переменные, которые BAS заполняет во время работы (READ / COUNT с options.var). Сервис их не подставляет */
export const RUNTIME_VAR_PREFIX = 'vars.';

/** Неизвестные источники в valueSource и в {{шаблонах}} */
export function unknownSources(...texts: Array<string | null | undefined>) {
  const bad = new Set<string>();
  for (const t of texts) {
    if (!t) continue;
    for (const m of t.matchAll(TEMPLATE_VAR_RE)) if (!VALUE_SOURCES[m[1]!] && !m[1]!.startsWith(RUNTIME_VAR_PREFIX)) bad.add(m[1]!);
  }
  return [...bad];
}
