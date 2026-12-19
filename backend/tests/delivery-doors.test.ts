import { describe, expect, it } from 'vitest';

const { mapOrder, deliveryKind, joinAddress } = await import('@/modules/crm/salesdrive/salesdrive.mapper');
const { sdOrderSchema } = await import('@/modules/crm/salesdrive/salesdrive.types');
const { matchWhen, streetName, houseSuffix } = await import('@/modules/templates/plan.service');
const { postIndexOf } = await import('@/modules/crm/salesdrive/salesdrive.mapper');

// Заявка №19 из SalesDrive: Нова пошта, адресная доставка (WarehouseDoors) - отделения нет, адрес частями
const raw = {
  id: 19,
  statusId: 1,
  updateAt: '2026-12-19 11:33:07',
  shipping_method: 9,
  payment_method: 12,
  ord_delivery_data: [
    {
      provider: 'novaposhta',
      type: 'WarehouseDoors',
      trackingNumber: '',
      cityName: 'Київ',
      streetName: 'вул. 10-а Садова',
      house: '983a',
      flat: '4',
      cityRef: '8d5a980d-391c-11dd-90d9-001a92567626'
    }
  ],
  primaryContact: { lName: 'user1', fName: 'user2', mName: 'user3', phone: ['0999999999'] },
  products: [{ amount: 1, price: 2197, sku: '5094578 (OD)', text: 'Mini UPS' }]
};

describe('Адресная доставка из SalesDrive', () => {
  it('улица, дом, квартира и общий адрес; вид - DOORS; отделения нет', () => {
    const o = mapOrder(sdOrderSchema.parse(raw));
    expect(o.delivery).toMatchObject({
      city: 'Київ',
      kind: 'DOORS',
      street: 'вул. 10-а Садова',
      house: '983a',
      flat: '4',
      address: 'вул. 10-а Садова, 983a, кв. 4',
      branch: null
    });
  });
  it('вид доставки по типу и по данным', () => {
    expect(deliveryKind('WarehouseWarehouse')).toBe('BRANCH');
    expect(deliveryKind('WarehousePostomat')).toBe('POSTOMAT');
    expect(deliveryKind(null, '12')).toBe('BRANCH');
    expect(deliveryKind(null, null, 'вул. Садова')).toBe('DOORS');
    expect(deliveryKind(null)).toBeNull();
    expect(joinAddress('вул. Садова', '1', null)).toBe('вул. Садова, 1');
    expect(joinAddress(null, null, null)).toBeNull();
  });
  it('when.deliveryKind в IF', () => {
    const g = { delivery: [], payment: [] };
    const base = { deliveryCrmId: 9, paymentCrmId: 12, supplierPayment: 'NONE' };
    expect(matchWhen({ deliveryKind: ['DOORS'] }, { ...base, deliveryKind: 'DOORS' }, g)).toBe(true);
    expect(matchWhen({ deliveryKind: ['DOORS'] }, { ...base, deliveryKind: 'BRANCH' }, g)).toBe(false);
    expect(matchWhen({ delivery: ['method:9'], deliveryKind: ['BRANCH'], not: true }, { ...base, deliveryKind: 'DOORS' }, g)).toBe(true);
    expect(matchWhen({ deliveryKind: ['UNKNOWN'] }, { ...base, deliveryKind: null }, g)).toBe(true);
  });
  it('улица без типа, буква в доме, индекс', () => {
    expect(streetName('вул. 10-а Садова')).toBe('10-а Садова');
    expect(streetName('просп. Перемоги')).toBe('Перемоги');
    expect(streetName('Хрещатик')).toBe('Хрещатик');
    expect(houseSuffix('983a')).toBe('a');
    expect(houseSuffix('12/2')).toBe('/2');
    expect(houseSuffix('7')).toBeNull();
    expect(postIndexOf({ postcode: '01001' })).toBe('01001');
    expect(postIndexOf({ branchNumber: 9800 })).toBeNull();
    expect(postIndexOf({ branchNumber: '09100' })).toBe('09100');
    expect(postIndexOf(null)).toBeNull();
  });
});
