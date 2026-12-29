import { env } from '@/config/env';
import { z } from 'zod';
import { Prisma } from '@/generated/prisma/client';
import { prisma } from '@/lib/prisma';
import * as settings from '@/modules/settings/settings.service';
import { usage } from './salesdrive/salesdrive.rate-limiter';
import { purposes } from './salesdrive/request-info';

const date = z.iso.date().refine(d => d >= '2000-01-01' && d < '2100-01-01');
export const historyQuery = z
  .object({
    from: date,
    to: date,
    operation: z.enum(Object.keys(purposes) as [string, ...string[]]).optional(),
    source: z.enum(['auto', 'manual', 'unknown']).optional(),
    channel: z.enum(['api', 'pdf']).optional(),
    result: z.enum(['ok', 'error', '429', 'pending', 'network', 'repeated']).optional(),
    crmId: z
      .string()
      .regex(/^\d{1,24}$/)
      .optional(),
    page: z.coerce.number().int().min(1).max(1000000).default(1)
  })
  .refine(q => q.from <= q.to && Date.parse(q.to) - Date.parse(q.from) < 366 * 86400000, {
    path: ['to'],
    message: 'Выберите период до 366 дней'
  });
type Query = z.infer<typeof historyQuery>;
type Counts = {
  api: number;
  pdf: number;
  manual: number;
  errors: number;
  limited: number;
  repeated: number;
  total: number;
};
type Group = Counts & { day: string; operation: string };
type Row = {
  id: number;
  createdAt: Date;
  operation: string;
  manual: boolean | null;
  crmId: string | null;
  endpoint: string;
  requestPage: number | null;
  attempt: number | null;
  durationMs: number | null;
  statusCode: number | null;
  result: string;
};
const zero = (): Counts => ({ api: 0, pdf: 0, manual: 0, errors: 0, limited: 0, repeated: 0, total: 0 });
function add(target: Counts, row: Counts) {
  for (const k of Object.keys(zero()) as (keyof Counts)[]) target[k] += row[k];
  return target;
}

export async function history(q: Query) {
  // В БД UTC без часового пояса. Считаем границы отдельно, включая дни смены времени.
  const where = [
    Prisma.sql`provider IN ('salesdrive','salesdrive_pdf')`,
    Prisma.sql`created_at >= ((${q.from}::date::timestamp AT TIME ZONE 'Europe/Kyiv') AT TIME ZONE 'UTC')`,
    Prisma.sql`created_at < (((${q.to}::date + 1)::timestamp AT TIME ZONE 'Europe/Kyiv') AT TIME ZONE 'UTC')`
  ];
  if (q.operation) where.push(Prisma.sql`coalesce(operation,'legacy') = ${q.operation}`);
  if (q.channel) where.push(Prisma.sql`provider = ${q.channel === 'api' ? 'salesdrive' : 'salesdrive_pdf'}`);
  if (q.source)
    where.push(q.source === 'unknown' ? Prisma.sql`manual IS NULL` : Prisma.sql`manual = ${q.source === 'manual'}`);
  if (q.crmId) where.push(Prisma.sql`crm_id = ${q.crmId}`);
  const result = Prisma.sql`CASE
    WHEN status_code=429 THEN '429'
    WHEN status_code IS NULL AND duration_ms IS NULL THEN 'pending'
    WHEN status_code IS NULL THEN 'network'
    WHEN outcome='error' OR status_code NOT BETWEEN 200 AND 299 THEN 'error'
    ELSE 'ok' END`;
  if (q.result === 'repeated') where.push(Prisma.sql`attempt>1`);
  else if (q.result === 'error') where.push(Prisma.sql`(${result}) IN ('error','429','network')`);
  else if (q.result) where.push(Prisma.sql`(${result}) = ${q.result}`);
  const filter = Prisma.join(where, ' AND ');
  const limit = 50;
  const [[groups, rows], rateLimit, rotation] = await Promise.all([
    prisma.$transaction(
      [
        prisma.$queryRaw<Group[]>`SELECT
        to_char(created_at AT TIME ZONE 'UTC' AT TIME ZONE 'Europe/Kyiv','YYYY-MM-DD') AS day,
        coalesce(operation,'legacy') AS operation, count(*)::int AS total,
        count(*) FILTER (WHERE provider='salesdrive')::int AS api,
        count(*) FILTER (WHERE provider='salesdrive_pdf')::int AS pdf,
        count(*) FILTER (WHERE manual)::int AS manual,
        count(*) FILTER (WHERE (${result}) IN ('error','429','network'))::int AS errors,
        count(*) FILTER (WHERE status_code=429)::int AS limited,
        count(*) FILTER (WHERE attempt>1)::int AS repeated
        FROM crm_request_log WHERE ${filter}
        GROUP BY 1,2 ORDER BY 1 DESC`,
        prisma.$queryRaw<Row[]>`SELECT id, created_at AS "createdAt", coalesce(operation,'legacy') AS operation,
        manual, crm_id AS "crmId", endpoint, request_page AS "requestPage", attempt, duration_ms AS "durationMs",
        status_code AS "statusCode", ${result} AS result FROM crm_request_log WHERE ${filter}
        ORDER BY created_at DESC,id DESC LIMIT ${limit} OFFSET ${(q.page - 1) * limit}`
      ],
      { isolationLevel: 'RepeatableRead' }
    ),
    usage(),
    settings.get('crmHistory')
  ]);
  const total = zero();
  const days = new Map<string, Counts>();
  const reasons = new Map<string, Counts>();
  for (const group of groups) {
    add(total, group);
    days.set(group.day, add(days.get(group.day) ?? zero(), group));
    reasons.set(group.operation, add(reasons.get(group.operation) ?? zero(), group));
  }
  return {
    total,
    rateLimit,
    rotation,
    limit,
    purposes,
    reserve: env.SALESDRIVE_MANUAL_RESERVE,
    daily: Array.from(days, ([day, c]) => ({ day, ...c })),
    breakdown: Array.from(reasons, ([operation, c]) => ({ operation, ...c })).sort((a, b) => b.total - a.total),
    rows: rows.map(r => ({
      ...r,
      method:
        r.endpoint === '/api/orders/{id}'
          ? 'PUT'
          : ['/api/order/update/', '/api/orders'].includes(r.endpoint)
            ? 'POST'
            : 'GET'
    }))
  };
}
