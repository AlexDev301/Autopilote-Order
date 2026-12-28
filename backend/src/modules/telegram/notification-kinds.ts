import type { AppEvents } from '@/lib/events';

export const notificationKinds = {
  unavailable: 'Нет товара в наличии',
  price: 'Изменилась цена',
  placement: 'Ошибка оформления заказа',
  marketLow: 'Низкий баланс маркетплейса',
  marketNegative: 'Минус на балансе маркетплейса',
  marketBonusLow: 'Мало бонусов маркетплейса',
  marketBonusEmpty: 'Закончились бонусы маркетплейса',
  marketError: 'Ошибка проверки маркетплейса',
  lowBalance: 'Низкий баланс',
  funds: 'Не хватает денег на заказ',
  verify: 'Нужно проверить баланс',
  cost: 'Нет закупочной цены',
  payment: 'Оплата поставщику',
  refusal: 'Отказ покупателя',
  cancel: 'Отмена у поставщика',
  supplierTtnChange: 'Поставщик изменил ТТН',
  ttn: 'ТТН и PDF',
  site: 'Изменился сайт поставщика',
  runner: 'Исполнитель не отвечает',
  stock: 'База товаров и свой склад',
  blackbox: 'Проверка покупателя',
  data: 'Данные заявки и поставщик',
  crm: 'Ошибки SalesDrive',
  supplier: 'Мониторинг и доступ к поставщику',
  other: 'Прочие тикеты'
};
type Kind = keyof typeof notificationKinds;
export const kindKeys = Object.keys(notificationKinds) as [Kind, ...Kind[]];

export function notificationKind(t: Pick<AppEvents['ticket.created'][0], 'dedupeKey' | 'title' | 'productIssue'>): Kind {
  if (t.productIssue === 'OUT_OF_STOCK') return 'unavailable';
  if (t.productIssue === 'PRICE_CHANGED') return 'price';
  const key = t.dedupeKey ?? '';
  if (key.startsWith('market-balance:')) {
    if (key.endsWith(':bonus:EMPTY')) return 'marketBonusEmpty';
    if (key.endsWith(':bonus:LOW')) return 'marketBonusLow';
    if (key.endsWith(':error')) return 'marketError';
    return key.endsWith(':NEGATIVE') ? 'marketNegative' : 'marketLow';
  }
  if (key.startsWith('template:')) return 'site';
  if (key.startsWith('crm:') || key.endsWith(':crm-check')) return 'crm';
  if (key.startsWith('cancel:') || key.endsWith(':supplier-canceled')) return 'cancel';
  if (key.startsWith('blackbox:') || key.endsWith(':buyer')) return 'blackbox';
  if (/^(product-lookup|base-supplier):|:stock$/.test(key)) return 'stock';
  if (key.endsWith(':low-balance')) return 'lowBalance';
  if (key.endsWith(':funds:low')) return 'funds';
  if (key.endsWith(':funds:unknown')) return 'verify';
  if (key.endsWith(':funds:price')) return 'cost';
  if (key.endsWith(':supplier-payment')) return 'payment';
  if (key.endsWith(':refusal')) return 'refusal';
  if (key.endsWith(':placement')) return 'placement';
  if (key.endsWith(':unavailable')) return t.title.startsWith('Изменилась цена') ? 'price' : 'unavailable';
  if (key.endsWith(':supplier-ttn-change')) return 'supplierTtnChange';
  if (/:(ttn-timeout|ttn-pdf|no-crm-ttn)$/.test(key)) return 'ttn';
  if (key.endsWith(':stale')) return 'runner';
  if (/:(data|supplier|supplier-choice)$/.test(key)) return 'data';
  if (/^(supplier|service-order):|:api-/.test(key)) return 'supplier';
  return 'other';
}
