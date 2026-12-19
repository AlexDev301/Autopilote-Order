import { optDrop } from './opt-drop';
import type { SupplierApiAdapter } from './types';

// Все адаптеры API поставщиков. Новый поставщик с API: файл-адаптер рядом + строка здесь
const ADAPTERS: SupplierApiAdapter[] = [optDrop];

export function getAdapter(key: string | null | undefined) {
  return key ? (ADAPTERS.find(a => a.key === key) ?? null) : null;
}

export function listAdapters() {
  return ADAPTERS.map(a => ({ key: a.key, label: a.label, maxBatch: a.maxBatch }));
}
