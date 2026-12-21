import type {
  SaveTemplateDto,
  StoredStep,
  StoredTemplate,
  TemplateForm,
  TemplatePopup,
  TemplateStep,
  TemplateSlot,
  TemplateVariant,
  MonitorKind
} from '@/api/types';
import { isMonitorSlot } from '@/api/types';

/** Убирает null и служебные поля БД: в PUT они не нужны (null там часто не проходит валидацию) */
function compact<T extends object>(obj: T, drop: readonly string[]): Record<string, unknown> {
  return Object.fromEntries(Object.entries(obj).filter(([k, v]) => v !== null && v !== undefined && !drop.includes(k)));
}

const bySortOrder = <T extends { sortOrder: number }>(a: T, b: T) => a.sortOrder - b.sortOrder;

/** Шаг из БД → шаг для редактирования; вложенные шаги блока - рекурсивно. Скриншот NONE не пишем (по умолчанию) */
function stepToDto(s: StoredStep): TemplateStep {
  const dto = compact(s, ['id', 'sortOrder', 'supplierFormId', 'parentId', 'steps']) as unknown as TemplateStep;
  if (dto.screenshot === 'NONE') delete dto.screenshot;
  // Значения по умолчанию в JSON не пишем - шаблон короче и читается легче
  if (dto.waitBeforeMs === 0) delete dto.waitBeforeMs;
  if (dto.attempts === 1) delete dto.attempts;
  if (dto.retryDelayMs === 1000) delete dto.retryDelayMs;
  if (s.steps?.length) dto.steps = [...s.steps].sort(bySortOrder).map(stepToDto);
  return dto;
}

/**
 * Шаблон из GET (формат БД) → тело PUT (формат редактирования).
 * Сохранение создаёт новую версию шаблона - поэтому id форм и шагов не передаются.
 */
export function storedToDto(t: StoredTemplate): SaveTemplateDto {
  const forms: TemplateForm[] = [...t.forms].sort(bySortOrder).map(f => ({
    ...(compact(f, ['id', 'sortOrder', 'supplierTemplateId', 'steps']) as Omit<TemplateForm, 'steps'>),
    steps: [...f.steps].sort(bySortOrder).map(stepToDto)
  }));
  const popups = t.popups.map(p => {
    const dto = compact(p, ['id', 'supplierTemplateId', 'sortOrder']) as unknown as TemplatePopup;
    if (dto.appearTimeoutMs === 0) delete dto.appearTimeoutMs;
    return dto;
  });

  return {
    name: t.name,
    ...(!t.kind || t.kind === 'ORDER' ? { requiresBalance: t.requiresBalance ?? true } : {}),
    commentTemplate: t.commentTemplate,
    searchStartUrl: t.searchStartUrl,
    searchUrlTemplate: t.searchUrlTemplate,
    searchQueryTemplate: t.searchQueryTemplate,
    forms,
    popups
  };
}

/**
 * Заготовка нового шаблона под вариант: вход + оформление с полями, которые нужны именно этому варианту.
 * Селекторы - примерные, их нужно заменить на реальные с сайта поставщика.
 */
export function emptyTemplate(variant: TemplateSlot, supplierName: string): SaveTemplateDto {
  if (isMonitorSlot(variant)) return emptyMonitorTemplate(variant, supplierName);
  const login: TemplateForm = {
    name: 'Вход',
    pageType: 'LOGIN',
    condition: 'ALWAYS',
    steps: [
      step('Логин', 'FILL', '#login', 'credentials.login'),
      step('Пароль', 'FILL', '#password', 'credentials.password'),
      step('Войти', 'CLICK', 'button[type=submit]')
    ]
  };
  const readOrderId = { ...step('Номер заказа у поставщика', 'READ', '.order-number'), fieldKey: 'supplierOrderId' };
  // Страница товара повторяется для каждой позиции: количество и «в корзину»
  const product: TemplateForm = {
    name: 'Товар',
    pageType: 'PRODUCT',
    condition: 'ALWAYS',
    steps: [step('Количество', 'FILL', 'input.qty', 'item.quantity'), step('В корзину', 'CLICK', 'button.add-to-cart')]
  };

  const ownTtnSteps = [
    step('Отправка по своей ТТН', 'CHECK', '#own-ttn'),
    step('Номер ТТН', 'FILL', '#ttn', 'ttn.number'),
    ...(variant === 'OWN_TTN_FILE' ? [step('PDF ТТН', 'UPLOAD', 'input[type=file]', 'ttn.fileUrl')] : [])
  ];
  const recipientSteps = [
    step('Фамилия', 'FILL', '#last-name', 'recipient.lastName'),
    step('Имя', 'FILL', '#first-name', 'recipient.firstName'),
    step('Телефон', 'FILL', '#phone', 'recipient.phone'),
    step('Город', 'FILL', '#city', 'delivery.city'),
    step('Отделение', 'FILL', '#branch', 'delivery.branch'),
    // Цена продажи по каждой позиции: поставщик по ней оформит наложенный платёж.
    // {{item.index}} - номер строки товара (1, 2, 3…): шаг повторится для каждой позиции заказа
    step('Цена продажи', 'FILL', 'tr:nth-child({{item.index}}) input.sale-price', 'item.price')
  ];

  const checkoutSteps =
    variant === 'OWN_TTN' || variant === 'OWN_TTN_FILE'
      ? ownTtnSteps
      : variant === 'SUPPLIER_TTN'
        ? recipientSteps
        : [
            step('ФИО получателя', 'FILL', '#name', 'recipient.fullName'),
            step('Телефон', 'FILL', '#phone', 'recipient.phone')
          ];

  const forms: TemplateForm[] = [
    login,
    product,
    {
      name: 'Оформление',
      pageType: 'CHECKOUT',
      condition: 'ALWAYS',
      steps: [
        ...checkoutSteps,
        step('Комментарий', 'FILL', '#comment', 'supplier.comment'),
        step('Подтвердить', 'CLICK', '#submit')
      ]
    },
    { name: 'Заказ оформлен', pageType: 'SUCCESS', condition: 'ALWAYS', steps: [readOrderId] }
  ];
  // ТТН создаёт поставщик - после оформления BAS ждёт и читает его ТТН
  if (variant === 'SUPPLIER_TTN') {
    forms.push({
      name: 'ТТН поставщика',
      pageType: 'TTN',
      condition: 'ALWAYS',
      steps: [{ ...step('Номер ТТН поставщика', 'READ', '.ttn-number'), fieldKey: 'ttnNumber' }]
    });
  }

  return {
    name: `${supplierName} · ${VARIANT_NAMES[variant]}`,
    requiresBalance: true,
    commentTemplate: 'Заказ {{order.crmId}}',
    searchStartUrl: null,
    searchUrlTemplate: null,
    searchQueryTemplate: '{{item.sku}}',
    forms,
    popups: []
  };
}

const VARIANT_NAMES: Record<TemplateVariant, string> = {
  ALWAYS: 'универсальный',
  OWN_TTN: 'по нашей ТТН',
  OWN_TTN_FILE: 'по нашей ТТН + PDF',
  SUPPLIER_TTN: 'ТТН поставщика'
};

function step(name: string, action: TemplateStep['action'], selector: string, valueSource?: string): TemplateStep {
  return {
    name,
    action,
    selectorType: 'CSS',
    selector,
    ...(valueSource ? { valueSource } : {}),
    condition: 'ALWAYS',
    required: true,
    waitAfterMs: 0,
    timeoutMs: 10_000
  };
}

/**
 * Заготовка шаблона мониторинга: открыть «Мои заказы» поставщика с поиском по номеру заказа
 * и прочитать статус (STATUS) или ТТН (TTN) из строки этого заказа. Селекторы - примерные.
 */
function emptyMonitorTemplate(kind: MonitorKind, supplierName: string): SaveTemplateDto {
  if (kind === 'CANCEL') {
    return {
      name: `${supplierName} · Отмена заказа`,
      commentTemplate: null, searchStartUrl: null, searchUrlTemplate: null, searchQueryTemplate: null,
      forms: [{
        name: 'Карточка заказа', pageType: 'OTHER', condition: 'ALWAYS',
        urlPattern: 'https://site.example/orders/{{order.supplierOrderId}}',
        steps: [
          { ...step('Сверить номер заказа', 'READ', '.order-number'), fieldKey: 'supplierOrderId' },
          { ...step('Проверить статус до отмены', 'READ', '.order-status'), fieldKey: 'supplierStatus' },
          step('Отменить заказ', 'CLICK', 'button.cancel-order'),
          step('Подтвердить отмену (удалите шаг, если нет окна)', 'CLICK', 'button.confirm-cancel'),
          { ...step('Проверить отмену', 'READ', '.order-status'), fieldKey: 'supplierStatus', waitBeforeMs: 1000 }
        ]
      }],
      popups: []
    };
  }
  const read =
    kind === 'STATUS'
      ? {
          ...step(
            'Статус заказа',
            'READ',
            "//tr[contains(., '{{order.supplierOrderId}}')]//td[contains(@class,'status')]"
          ),
          fieldKey: 'supplierStatus'
        }
      : {
          ...step(
            'ТТН поставщика',
            'READ',
            "//tr[contains(., '{{order.supplierOrderId}}')]//td[contains(@class,'ttn')]"
          ),
          fieldKey: 'ttnNumber'
        };
  return {
    name: `${supplierName} · ${kind === 'STATUS' ? 'Статус заказа' : 'Ожидание ТТН'}`,
    commentTemplate: null,
    searchStartUrl: null,
    searchUrlTemplate: null,
    searchQueryTemplate: null,
    forms: [
      {
        name: 'Вход',
        pageType: 'LOGIN',
        condition: 'ALWAYS',
        steps: [
          step('Логин', 'FILL', '#login', 'credentials.login'),
          step('Пароль', 'FILL', '#password', 'credentials.password'),
          step('Войти', 'CLICK', 'button[type=submit]')
        ]
      },
      {
        name: 'Мои заказы',
        pageType: 'OTHER',
        condition: 'ALWAYS',
        urlPattern: 'https://site.example/orders',
        steps: [
          step('Поиск по номеру заказа', 'FILL', 'input.orders-search', 'order.supplierOrderId'),
          step('Найти', 'CLICK', 'button.orders-search-submit'),
          { ...read, selectorType: 'XPATH' }
        ]
      }
    ],
    popups: []
  };
}
