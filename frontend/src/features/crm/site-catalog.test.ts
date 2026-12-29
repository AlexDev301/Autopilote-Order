import { expect, it } from 'vitest';
import { marketNames, mergeSites } from './site-catalog';

const site = { id: '117', name: 'First', marketplace: 'Rozetka', active: true };
it('обновляет по ID и сохраняет сопоставления, в том числе архивные', () => {
  const added = { ...site, id: '25', marketplace: '' };
  const changed = { ...site, name: 'Second', marketplace: '' };
  const archived = { ...site, id: '10' };
  expect(mergeSites([site, archived], [changed, added])).toEqual([
    { ...site, name: 'Second' },
    { ...archived, active: false },
    added
  ]);
});
it('присваивает ID ручному сайту только при однозначном совпадении', () => {
  const manual = { ...site, id: '', name: ' first ' };
  const incoming = { ...site, marketplace: '' };
  expect(mergeSites([manual], [incoming])).toEqual([site]);
  expect(mergeSites([manual], [incoming, { ...incoming, id: '4' }])).toHaveLength(3);
});
it('оставляет только введённые названия без предустановок и повторов', () => {
  expect(marketNames([])).toEqual([]);
  expect(marketNames(['  ', 'New  Shop', 'new shop', 'Market '])).toEqual(['New  Shop', 'Market']);
});
