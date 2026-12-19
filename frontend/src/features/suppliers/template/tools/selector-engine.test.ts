// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';

import {
  checkSelectors,
  collectSelectors,
  looksGenerated,
  parseHtml,
  runQuery,
  suggestSelectors
} from './selector-engine';

const HTML = `
<form id="checkout" name="order">
  <input type="hidden" name="token" value="abc">
  <input name="phone" placeholder="Телефон" value="0501234567">
  <input id="input-8f3a2c91" class="css-1x2y3z" name="city">
  <select name="delivery"><option value="np" selected>Нова Пошта</option><option value="up">Укрпошта</option></select>
  <button type="submit" class="btn btn-primary">Оформить заказ</button>
  <div style="display:none"><button class="btn">Скрытая</button></div>
</form>
<table class="cart"><tr class="cart-item"><td class="sku">AB-1</td><td><input class="qty" value="2"></td></tr>
<tr class="cart-item"><td class="sku">CD-2</td><td><input class="qty" value="1"></td></tr></table>
<script>window.hacked = true</script>`;

describe('Тестер селекторов', () => {
  const doc = parseHtml(HTML);

  it('CSS и XPath, извлечение текста, value и атрибута; скрипты не выполняются', () => {
    expect(runQuery(doc, 'CSS', 'input[name="phone"]').matches[0]?.value).toBe('0501234567');
    expect(runQuery(doc, 'CSS', 'select[name="delivery"]', 'value').matches[0]?.value).toBe('np');
    expect(runQuery(doc, 'CSS', '.cart-item .sku').matches.map(m => m.value)).toEqual(['AB-1', 'CD-2']);
    expect(runQuery(doc, 'XPATH', "//button[normalize-space()='Оформить заказ']").count).toBe(1);
    expect(runQuery(doc, 'XPATH', '//input[@name="phone"]/@placeholder').matches[0]?.label).toContain('input');
    expect(runQuery(doc, 'CSS', 'input[name="phone"]', 'attr', 'placeholder').matches[0]?.value).toBe('Телефон');
    expect((window as unknown as { hacked?: boolean }).hacked).toBeUndefined();
  });

  it('скрытые элементы, ошибки синтаксиса, {{переменные}}', () => {
    const r = runQuery(doc, 'CSS', 'button.btn');
    expect([r.count, r.visible]).toEqual([2, 1]);
    expect(runQuery(doc, 'CSS', 'input[name="token"]').visible).toBe(0);
    expect(runQuery(doc, 'CSS', 'div[[').error).toContain('Ошибка в селекторе');
    expect(runQuery(doc, 'XPATH', '//li[').ok).toBe(false);
    expect(runQuery(doc, 'XPATH', "//li[contains(., '{{delivery.city}}')]").error).toContain('{{');
  });

  it('предлагает надёжные селекторы и отбрасывает сгенерированные', () => {
    expect(looksGenerated('css-1x2y3z')).toBe(true);
    expect(looksGenerated('input-8f3a2c91')).toBe(true);
    expect(looksGenerated('phone')).toBe(false);
    const phone = suggestSelectors(doc.querySelector('input[name="phone"]')!);
    expect(phone[0]).toMatchObject({ selector: 'input[name="phone"]', count: 1 });
    const city = suggestSelectors(doc.querySelector('input[name="city"]')!);
    expect(city.find(s => s.selector.startsWith('#input-'))?.note).toContain('сгенерированный');
    expect(city[0]).toMatchObject({ selector: 'input[name="city"]', count: 1, risky: false });
    expect(city.find(s => s.selector.startsWith('#input-'))?.risky).toBe(true);
    const btn = suggestSelectors(doc.querySelector('button[type="submit"]')!);
    expect(
      btn.some(
        s => s.type === 'XPATH' && s.selector === "//button[normalize-space()='Оформить заказ']" && s.count === 1
      )
    ).toBe(true);
    // Каждое предложение действительно находит этот элемент
    for (const s of phone.filter(x => x.count === 1)) expect(runQuery(doc, s.type, s.selector).count).toBe(1);
  });

  it('проверка шаблона: все селекторы страниц, блоков, проверок и окон', () => {
    const tpl = {
      forms: [
        {
          name: 'Корзина',
          steps: [
            { name: 'Сколько', action: 'COUNT', selector: '.cart-item' },
            {
              name: 'Цены',
              action: 'FOR_EACH_ITEM',
              selector: '.cart-item',
              options: { matchSelector: '.sku' },
              steps: [{ name: 'Кол-во', action: 'FILL', selector: 'input.qty' }]
            },
            { name: 'Нет кнопки', action: 'CLICK', selector: '#nope' },
            {
              name: 'Оформить',
              action: 'CLICK',
              selector: 'button[type="submit"]',
              attempts: 3,
              options: { expect: { type: 'EXISTS', selector: '.cart-item' } }
            },
            { name: 'Город', action: 'CLICK', selectorType: 'XPATH', selector: "//li[.='{{delivery.city}}']" },
            { name: 'Скрытая', action: 'CLICK', selector: 'div[style] button' }
          ]
        }
      ],
      popups: [{ name: 'Баннер', selector: '.promo', closeSelector: '.promo .x' }]
    };
    const refs = collectSelectors(tpl);
    expect(refs.map(r => r.where)).toContain('Корзина → Цены → Кол-во');
    const res = checkSelectors(doc, refs);
    const by = (w: string) => res.find(r => r.where === w)!;
    expect(by('Корзина → Сколько').status).toBe('ok');
    expect(by('Корзина → Цены → Кол-во')).toMatchObject({ status: 'ok', relative: true, count: 2 });
    expect(by('Корзина → Нет кнопки').status).toBe('missing');
    expect(by('Корзина → Оформить (проверка успеха)')).toMatchObject({ status: 'ok', required: false });
    expect(by('Корзина → Город').status).toBe('skip');
    expect(by('Корзина → Скрытая').status).toBe('hidden');
    expect(res.filter(r => r.where.startsWith('Окно')).every(r => r.status === 'missing' && !r.required)).toBe(true);
    // Один шаг / селектор из ответа помощника
    expect(collectSelectors({ selector: '#x', selectorType: 'CSS' })).toHaveLength(1);
  });
});
