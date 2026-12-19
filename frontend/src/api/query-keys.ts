import type { OrdersQuery, TicketsQuery } from './types';

/**
 * Фабрика ключей React Query.
 * Ключи - иерархические массивы: invalidateQueries({ queryKey: qk.orders.all })
 * сбросит и списки, и карточки, и статистику заданий одним вызовом.
 */
export const qk = {
  auth: {
    me: ['auth', 'me'] as const,
    sessions: ['auth', 'sessions'] as const
  },
  orders: {
    all: ['orders'] as const,
    list: (q: OrdersQuery) => ['orders', 'list', q] as const,
    stats: ['orders', 'stats'] as const,
    detail: (id: number) => ['orders', 'detail', id] as const,
    plan: (id: number, kind = 'ORDER') => ['orders', 'plan', id, kind] as const
  },
  suppliers: {
    all: ['suppliers'] as const,
    list: (q: object = {}) => ['suppliers', 'list', q] as const,
    detail: (id: number) => ['suppliers', 'detail', id] as const,
    /** Всё о шаблонах поставщика - для инвалидации одним вызовом */
    templates: (id: number) => ['suppliers', 'template', id] as const,
    variants: (id: number) => ['suppliers', 'template', id, 'variants'] as const,
    template: (id: number, variant: string) => ['suppliers', 'template', id, 'variant', variant] as const,
    versions: (id: number, variant: string) => ['suppliers', 'template', id, 'versions', variant] as const,
    statuses: (id: number) => ['suppliers', 'statuses', id] as const,
    knownStatuses: (id: number) => ['suppliers', 'statuses', id, 'known'] as const,
    apiAdapters: ['suppliers', 'api-adapters'] as const
  },
  templatesMeta: ['templates', 'meta'] as const,
  tickets: {
    all: ['tickets'] as const,
    list: (q: TicketsQuery) => ['tickets', 'list', q] as const
  },
  apiKeys: {
    all: ['api-keys'] as const,
    list: (includeRevoked: boolean) => ['api-keys', 'list', includeRevoked] as const,
    scopes: ['api-keys', 'scopes'] as const
  },
  users: {
    all: ['users'] as const,
    list: (search: string) => ['users', 'list', search] as const
  },
  settings: {
    all: ['settings'] as const,
    checklist: ['settings', 'checklist'] as const
  },
  crm: {
    all: ['crm'] as const,
    syncStatus: ['crm', 'sync-status'] as const,
    outbox: (q: object) => ['crm', 'outbox', q] as const,
    taskStatuses: ['crm', 'task-statuses'] as const,
    refusals: ['crm', 'refusals'] as const
  },
  files: {
    all: ['files'] as const,
    list: (q: object) => ['files', 'list', q] as const
  },
  dictionaries: {
    delivery: ['dictionaries', 'delivery'] as const,
    payment: ['dictionaries', 'payment'] as const
  },
  productLookup: {
    status: ['product-lookup', 'status'] as const
  },
  analytics: {
    all: ['analytics'] as const,
    summary: (q: object) => ['analytics', 'summary', q] as const,
    calls: (q: object) => ['analytics', 'calls', q] as const
  },
  blackbox: {
    status: ['blackbox', 'status'] as const,
    reports: (q: object) => ['blackbox', 'reports', q] as const,
    draft: (orderId: number) => ['blackbox', 'draft', orderId] as const
  },
  telegram: {
    me: ['telegram', 'me'] as const,
    links: ['telegram', 'links'] as const
  },
  novaposhta: {
    status: ['novaposhta', 'status'] as const,
    search: (q: string) => ['novaposhta', 'search', q] as const
  }
};
