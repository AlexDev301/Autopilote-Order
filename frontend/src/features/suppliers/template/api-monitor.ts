import type { Supplier } from '@/api/types';

/** Мониторинг через API поставщика активен (адаптер, токен и галочка) */
export function apiMonitorActive(s: Pick<Supplier, 'apiProvider' | 'hasApiToken' | 'apiMonitor'>) {
  return Boolean(s.apiProvider && s.hasApiToken && s.apiMonitor);
}
