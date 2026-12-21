import { describe, expect, it } from 'vitest';

import type { StoredTemplate } from '@/api/types';

import { emptyTemplate, storedToDto } from './convert';

const stored = {
  id: 4,
  name: 'Шаблон',
  supplierId: 7,
  version: 4,
  isActive: true,
  commentTemplate: 'Заказ {{order.crmId}}',
  searchStartUrl: null,
  searchUrlTemplate: null,
  searchQueryTemplate: null,
  createdById: 1,
  createdAt: '2026-12-14T12:00:00.000Z',
  popups: [
    {
      id: 1,
      name: 'Cookies',
      selectorType: 'CSS',
      selector: '.cookie',
      closeSelector: '.cookie button',
      closeKey: null,
      pageTypes: [],
      waitAfterMs: 300,
      description: null
    }
  ],
  forms: [
    {
      id: 17,
      name: 'Оформление',
      pageType: 'CHECKOUT',
      urlPattern: null,
      condition: 'ALWAYS',
      sortOrder: 1,
      description: null,
      steps: []
    },
    {
      id: 16,
      name: 'Вход',
      pageType: 'LOGIN',
      urlPattern: 'https://x/login',
      condition: 'ALWAYS',
      sortOrder: 0,
      description: null,
      steps: [
        {
          id: 57,
          name: 'Пароль',
          fieldKey: null,
          action: 'FILL',
          selectorType: 'CSS',
          selector: '#pass',
          valueSource: 'credentials.password',
          value: null,
          options: null,
          condition: 'ALWAYS',
          required: true,
          sortOrder: 1,
          waitAfterMs: 0,
          timeoutMs: 10000,
          description: null
        },
        {
          id: 56,
          name: 'Логин',
          fieldKey: null,
          action: 'FILL',
          selectorType: 'CSS',
          selector: '#login',
          valueSource: 'credentials.login',
          value: null,
          options: null,
          condition: 'ALWAYS',
          required: true,
          sortOrder: 0,
          waitAfterMs: 0,
          timeoutMs: 10000,
          description: null
        }
      ]
    }
  ]
} as unknown as StoredTemplate;

describe('storedToDto', () => {
  const dto = storedToDto(stored);

  it('сохраняет отказ от оплаты с баланса только у шаблона оформления', () => {
    expect(dto.requiresBalance).toBe(true);
    expect(storedToDto({ ...stored, kind: 'ORDER', requiresBalance: false }).requiresBalance).toBe(false);
    expect(storedToDto({ ...stored, kind: 'TTN' })).not.toHaveProperty('requiresBalance');
    expect(emptyTemplate('STATUS', 'Test')).not.toHaveProperty('requiresBalance');
  });

  it('сортирует формы и шаги по sortOrder', () => {
    expect(dto.forms.map(f => f.name)).toEqual(['Вход', 'Оформление']);
    expect(dto.forms[0]?.steps.map(s => s.name)).toEqual(['Логин', 'Пароль']);
  });

  it('убирает служебные поля и null', () => {
    const s = dto.forms[0]?.steps[0] as unknown as Record<string, unknown>;
    expect(s).not.toHaveProperty('id');
    expect(s).not.toHaveProperty('sortOrder');
    expect(s).not.toHaveProperty('value');
    expect(s).not.toHaveProperty('fieldKey');
    expect(s.valueSource).toBe('credentials.login');
    expect(dto.forms[0]).not.toHaveProperty('description');
    expect(dto.forms[0]?.urlPattern).toBe('https://x/login');
  });

  it('переносит окна без id и пустых полей', () => {
    expect(dto.popups).toEqual([
      {
        name: 'Cookies',
        selectorType: 'CSS',
        selector: '.cookie',
        closeSelector: '.cookie button',
        pageTypes: [],
        waitAfterMs: 300
      }
    ]);
  });
});

describe('emptyTemplate', () => {
  const steps = (v: Parameters<typeof emptyTemplate>[0]) => emptyTemplate(v, 'X').forms.flatMap(f => f.steps);

  it('по нашей ТТН - поле номера ТТН; с PDF - ещё и загрузка файла', () => {
    expect(steps('OWN_TTN').some(s => s.valueSource === 'ttn.number')).toBe(true);
    expect(steps('OWN_TTN').some(s => s.action === 'UPLOAD')).toBe(false);
    expect(steps('OWN_TTN_FILE').some(s => s.action === 'UPLOAD' && s.valueSource === 'ttn.fileUrl')).toBe(true);
  });

  it('ТТН поставщика - адрес получателя, цена продажи по строкам и чтение ТТН поставщика', () => {
    expect(steps('SUPPLIER_TTN').some(s => s.valueSource?.startsWith('delivery.'))).toBe(true);
    expect(
      steps('SUPPLIER_TTN').some(s => s.valueSource === 'item.price' && s.selector.includes('{{item.index}}'))
    ).toBe(true);
    expect(steps('OWN_TTN').some(s => s.valueSource === 'item.price')).toBe(false);
    expect(steps('SUPPLIER_TTN').some(s => s.action === 'READ' && s.fieldKey === 'ttnNumber')).toBe(true);
  });

  it('в каждом варианте - количество товара и номер заказа у поставщика', () => {
    for (const v of ['ALWAYS', 'OWN_TTN', 'OWN_TTN_FILE', 'SUPPLIER_TTN'] as const) {
      expect(steps(v).some(s => s.valueSource === 'item.quantity')).toBe(true);
      expect(steps(v).some(s => s.fieldKey === 'supplierOrderId')).toBe(true);
    }
  });
});

describe('storedToDto: блоки', () => {
  it('вложенные шаги блока - деревом, без служебных полей; скриншот NONE не пишется', () => {
    const step = (id: number, sortOrder: number, extra: object = {}) => ({
      id,
      sortOrder,
      parentId: null,
      name: `Шаг ${id}`,
      fieldKey: null,
      action: 'CLICK',
      selectorType: 'CSS',
      selector: `.s${id}`,
      valueSource: null,
      value: null,
      options: null,
      condition: 'ALWAYS',
      required: true,
      waitAfterMs: 0,
      timeoutMs: 10000,
      waitBeforeMs: 0,
      attempts: 1,
      retryDelayMs: 1000,
      screenshot: 'NONE',
      description: null,
      ...extra
    });
    const t = {
      ...stored,
      forms: [
        {
          id: 1,
          name: 'Корзина',
          pageType: 'CART',
          urlPattern: null,
          condition: 'ALWAYS',
          sortOrder: 0,
          description: null,
          steps: [
            step(10, 0, {
              action: 'REPEAT',
              selector: '',
              options: { mode: 'TIMES', times: '{{vars.cartCount}}', maxIterations: 20, failOnLimit: true },
              steps: [
                step(12, 1, { parentId: 10, attempts: 3, retryDelayMs: 2000, waitBeforeMs: 500 }),
                step(11, 0, { parentId: 10, screenshot: 'AFTER' })
              ]
            })
          ]
        }
      ]
    } as unknown as StoredTemplate;
    const dto = storedToDto(t);
    const block = dto.forms[0]!.steps[0]!;
    expect(block.action).toBe('REPEAT');
    expect(block).not.toHaveProperty('screenshot');
    expect(block.steps!.map(s => s.name)).toEqual(['Шаг 11', 'Шаг 12']);
    expect(block.steps![0]).toMatchObject({ screenshot: 'AFTER' });
    expect(block.steps![0]).not.toHaveProperty('parentId');
    // Пауза и попытки: значения по умолчанию не пишутся, заданные - сохраняются
    expect(block.steps![0]).not.toHaveProperty('attempts');
    expect(block.steps![0]).not.toHaveProperty('waitBeforeMs');
    expect(block.steps![1]).toMatchObject({ attempts: 3, retryDelayMs: 2000, waitBeforeMs: 500 });
    expect(block.steps![0]).not.toHaveProperty('id');
  });
});
