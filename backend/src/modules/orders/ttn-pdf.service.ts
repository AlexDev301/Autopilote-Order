import { safeId } from '@/modules/crm/salesdrive/request-info';
import { env } from '@/config/env';
import { prisma } from '@/lib/prisma';
import { isS3Configured } from '@/lib/s3';
import { carrierFromProvider } from '@/modules/crm/salesdrive/salesdrive.client';
import * as files from '@/modules/files/files.service';
import * as tickets from '@/modules/tickets/tickets.service';
import { HttpError } from '@/shared/errors/http-error';

// PDF ТТН из SalesDrive (или другого сайта). Ссылка для задания:
//   1) своя ссылка способа доставки (delivery_methods.ttn_pdf_url), если задана;
//   2) иначе общая SALESDRIVE_TTN_PDF_URL, например {base}/{delivery_code}/print-marking/{ttn}/1/?formId=1,
//      где {delivery_code} - код страницы службы у способа доставки (delivery_methods.ttn_pdf_code),
//      для Новой почты без кода - nova-poshta. Нет кода (и это не Новая почта) - ссылки нет.
//   Старая общая ссылка без {delivery_code} (с nova-poshta в адресе) - только для Новой почты, как раньше.
// Скачиваем, проверяем, что это PDF, и кладём в S3 (kind=TTN) - ссылка уходит BAS в ttnFileDownloadUrl.
// Только для заданий «отправка по нашей ТТН» с требованием файла (ttnMode=OWN_TTN, ttnFileRequired).

// Сбрасываем только привязку и состояние загрузки. Сам файл в S3 и его запись остаются.
export const resetForNumber = {
  ttnFileKey: null, ttnFileUrl: null, ttnPdfNextAt: null, ttnPdfLastError: null, ttnPdfAttempts: 0
} as const;

const MAX_PDF_BYTES = 20 * 1024 * 1024;
/** Код страницы Новой почты в SalesDrive - по умолчанию для {delivery_code} */
export const NP_PDF_CODE = 'nova-poshta';

export function isTtnPdfEnabled() {
  return env.SALESDRIVE_TTN_PDF_ENABLED && isS3Configured();
}

/** Ссылка на PDF по шаблону ({base} - адрес SalesDrive, {ttn} - номер); по умолчанию - SALESDRIVE_TTN_PDF_URL */
export function ttnPdfUrl(ttn: string, template: string = env.SALESDRIVE_TTN_PDF_URL) {
  const base = env.SALESDRIVE_URL.replace(/\/$/, '');
  return template.replace('{base}', base).replace('{ttn}', encodeURIComponent(ttn));
}

type MethodPdf = { ttnPdfUrl: string | null; ttnPdfCode?: string | null } | null;

/**
 * Шаблон ссылки на PDF для задания: своя ссылка способа доставки, иначе общая SALESDRIVE_TTN_PDF_URL
 * с кодом страницы службы ({delivery_code}). null - ссылки нет, PDF не скачать.
 */
export function pdfUrlTemplateFor(order: { deliveryProvider: string | null; deliveryMethod: MethodPdf }) {
  if (order.deliveryMethod?.ttnPdfUrl) return order.deliveryMethod.ttnPdfUrl;
  const general = env.SALESDRIVE_TTN_PDF_URL;
  if (!general.includes('{delivery_code}')) return supportsCarrier(order.deliveryProvider) ? general : null;
  const code = order.deliveryMethod?.ttnPdfCode || (supportsCarrier(order.deliveryProvider) ? NP_PDF_CODE : null);
  return code ? general.replace('{delivery_code}', code) : null;
}

const NO_URL =
  'Для способа доставки этого заказа не задан код страницы или ссылка на PDF ТТН (Настройки → PDF ТТН по способам доставки)';

/** Новая почта - для неё код страницы по умолчанию (nova-poshta) */
export function supportsCarrier(deliveryProvider: string | null) {
  return carrierFromProvider(deliveryProvider) === 'novaposhta';
}

function npMarkingUrl(ttn: string, account: 1 | 2) {
  return ttnPdfUrl(ttn, `{base}/${NP_PDF_CODE}/print-marking/{ttn}/${account}/?formId=1`);
}

// Оба адреса НП входят в одну попытку. Меняем только стандартный путь SalesDrive,
// не затрагивая другие службы, внешние сайты и произвольные шаблоны.
type PdfContext = { crmId: string; manual: boolean; attempt: number };
export async function downloadTtnPdf(ttn: string, template?: string, ctx?: PdfContext): Promise<Buffer> {
  const configured = ttnPdfUrl(ttn, template);
  const primary = npMarkingUrl(ttn, 2);
  const fallback = npMarkingUrl(ttn, 1);
  // Оба варианта шаблона НП дают один и тот же порядок запросов. Другие формы
  // и домены используют свой адрес без подмены.
  const candidate = new URL(configured);
  candidate.hash = '';
  if (!candidate.pathname.endsWith('/')) candidate.pathname += '/';
  if (candidate.href !== new URL(primary).href && candidate.href !== new URL(fallback).href) {
    return downloadPdfAt(configured, ctx, 'pdf');
  }

  try {
    return await downloadPdfAt(primary, ctx, 'pdf2');
  } catch (first) {
    try {
      return await downloadPdfAt(fallback, ctx, 'pdf1');
    } catch (second) {
      const reason = (e: unknown) => (e instanceof Error ? e.message : String(e)).slice(0, 440);
      throw new Error(`Новая почта /2/ — ${reason(first)}. /1/ — ${reason(second)}`);
    }
  }
}

// Печатные формы идут отдельным каналом и не занимают слот API.
async function downloadPdfAt(url: string, ctx: PdfContext | undefined, operation: 'pdf'|'pdf1'|'pdf2') {
  const started = new Date();
  const info: {statusCode: number|null} = {statusCode:null};
  let outcome = 'error';
  try {
    const file = await readPdf(url, operation !== 'pdf', info);
    outcome = 'ok';
    return file;
  } finally {
    if (ctx && new URL(url).origin === new URL(env.SALESDRIVE_URL).origin) {
      await prisma.crmRequestLog.create({ data: {
        provider:'salesdrive_pdf', endpoint:'print-marking', operation, crmId:safeId(ctx.crmId),
        manual:ctx.manual, attempt:ctx.attempt, createdAt:started, statusCode:info.statusCode,
        durationMs:Date.now()-started.getTime(), outcome
      }}).catch(() => console.warn('[crm] Не удалось записать в журнал запрос PDF'));
    }
  }
}

async function readPdf(url: string, npMarking: boolean, info: {statusCode:number|null}): Promise<Buffer> {
  const deadline = npMarking ? AbortSignal.timeout(30_000) : undefined;
  const allowedOrigin = new URL(env.SALESDRIVE_URL).origin;
  // Ключ API - только на адрес SalesDrive: ссылка способа доставки может вести на другой сайт
  const apiKey = env.SALESDRIVE_TTN_PDF_SEND_API_KEY && new URL(url).origin === allowedOrigin ? env.SALESDRIVE_API_KEY : undefined;

  // С ключом API редиректы обрабатываем сами: только на тот же origin, что SALESDRIVE_URL,
  // иначе ключ ушёл бы на чужой сервер
  let res: Response | undefined;
  for (let hop = 0; hop <= 3; hop++) {
    res = await fetch(url, {
      // Accept - как у браузера: со строгим «application/pdf» SalesDrive отвечает 406 (не умеет отдать такой тип),
      // хотя по ссылке PDF. Что пришёл именно PDF, проверяем ниже по содержимому (%PDF-)
      headers: {
        Accept: 'application/pdf,application/octet-stream;q=0.9,*/*;q=0.8',
        'User-Agent': 'Mozilla/5.0 (compatible; AutoOrder/1.0)',
        ...(apiKey && { 'X-Api-Key': apiKey })
      },
      redirect: apiKey ? 'manual' : 'follow',
      signal: deadline ?? AbortSignal.timeout(30_000)
    });
    info.statusCode = res.status;
    if (!apiKey || res.status < 300 || res.status >= 400) break;
    await res.body?.cancel().catch(() => undefined);
    const location = res.headers.get('location');
    if (!location) throw new Error(`Редирект без Location при скачивании ${url}`);
    const next = new URL(location, url);
    if (next.origin !== allowedOrigin) {
      throw new Error(`Редирект на другой домен (${next.origin}) - ключ API не отправляем`);
    }
    url = next.toString();
    if (hop === 3) throw new Error('Слишком много редиректов');
  }
  if (!res || !res.ok) {
    await res?.body?.cancel().catch(() => undefined);
    throw new Error(`HTTP ${res?.status} при скачивании ${url}`);
  }

  const declared = Number(res.headers.get('content-length') ?? 0);
  if (declared > MAX_PDF_BYTES) {
    await res.body?.cancel().catch(() => undefined);
    throw new Error(`PDF слишком большой: ${declared} байт`);
  }

  // Читаем потоком и обрываем, как только превышен лимит (content-length может врать или отсутствовать)
  const chunks: Uint8Array[] = [];
  let total = 0;
  const reader = res.body?.getReader();
  if (reader) {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > MAX_PDF_BYTES) {
        await reader.cancel().catch(() => undefined);
        throw new Error(`PDF слишком большой: больше ${MAX_PDF_BYTES} байт`);
      }
      chunks.push(value);
    }
  }
  const buf = Buffer.concat(chunks);
  if (buf.subarray(0, 5).toString('latin1') !== '%PDF-') {
    const type = res.headers.get('content-type') ?? 'unknown';
    if (type.toLowerCase().includes('html')) {
      // Не включаем содержимое страницы, параметры URL или секреты в ошибки и тикеты.
      const sample = buf.subarray(0, 64 * 1024).toString('utf8');
      const passwordField = /<input\b[^<>]*\stype\s*=\s*["']?password\b/i.test(sample);
      const hint = passwordField ? 'HTML с полем пароля, проверьте авторизацию' : 'HTML-страница вместо файла';
      const key = apiKey ? 'отправлен' : 'не отправлен';
      const route = npMarking ? '' : '. Проверена одна ссылка, проверьте шаблон PDF способа доставки';
      throw new Error(`Ответ не PDF (HTTP ${res.status}). ${hint}. X-Api-Key ${key}${route}`);
    }
    throw new Error(`Ответ не PDF (${type})`);
  }
  return buf;
}

function backoffMs(attempts: number) {
  return Math.min(60_000 * 2 ** Math.max(0, attempts - 1), 2 * 60 * 60_000); // 1м, 2м, 4м ... до 2ч
}

/**
 * Скачать PDF ТТН для задания и привязать к нему. Ошибки фиксируются в задании
 * (повтор - в watchdog), после SALESDRIVE_TTN_PDF_MAX_ATTEMPTS - тикет.
 * force - ручной запуск: игнорирует счётчик попыток и уже привязанный файл.
 */
export async function fetchForOrder(orderId: number, opts: { force?: boolean } = {}) {
  const order = await prisma.order.findUnique({
    where: { id: orderId },
    select: {
      id: true,
      originalId: true,
      deliveryNumber: true,
      deliveryProvider: true,
      ttnFileKey: true,
      ttnPdfAttempts: true,
      ttnPdfNextAt: true,
      ttnFileUrl: true,
      ttnMode: true,
      ttnFileRequired: true,
      deliveryMethod: { select: { ttnPdfUrl: true, ttnPdfCode: true } }
    }
  });
  if (!order) throw HttpError.notFound('Order not found');
  const template = pdfUrlTemplateFor(order);
  if (!order.deliveryNumber) throw HttpError.conflict('У задания нет ТТН');
  // Автоматически - только если поставщику нужен файл; вручную (force) - всегда
  if (!opts.force && !(order.ttnMode === 'OWN_TTN' && order.ttnFileRequired)) return { status: 'not_required' as const };
  if (!isTtnPdfEnabled()) throw HttpError.serviceUnavailable('Скачивание PDF ТТН выключено или не настроен S3');
  if (!opts.force && order.ttnFileKey) return { status: 'exists' as const, key: order.ttnFileKey };
  if (!template) throw HttpError.conflict(NO_URL);

  const snapshot = {
    id: order.id, deliveryNumber: order.deliveryNumber, ttnFileKey: order.ttnFileKey, ttnFileUrl: order.ttnFileUrl,
    ttnPdfNextAt: order.ttnPdfNextAt, ttnPdfAttempts: order.ttnPdfAttempts,
    ttnMode: order.ttnMode, ttnFileRequired: order.ttnFileRequired
  };
  // Захват скачивания: один процесс за раз (сразу после установки ТТН и повтор из watchdog не пересекутся)
  if (!opts.force) {
    const now = new Date();
    const lease = new Date(now.getTime() + 5 * 60_000);
    const { count } = await prisma.order.updateMany({
      where: { ...snapshot, AND: { ttnPdfNextAt: { lte: now } } },
      data: { ttnPdfNextAt: lease }
    });
    if (!count) return { status: 'busy' as const };
    snapshot.ttnPdfNextAt = lease;
  }

  const ttn = order.deliveryNumber;
  try {
    const pdf = await downloadTtnPdf(ttn, template, {
      crmId:order.originalId, manual:Boolean(opts.force), attempt:order.ttnPdfAttempts+1
    });
    const stored = await files.store({ buffer: pdf, originalName: `TTN-${ttn}.pdf`, kind: 'TTN' });
    // Если пока качали, ТТН у задания сменили - не привязываем чужой файл
    const { count } = await prisma.order.updateMany({
      where: snapshot,
      data: { ttnFileKey: stored.key, ttnPdfNextAt: null, ttnPdfLastError: null, ttnPdfAttempts: order.ttnPdfAttempts + 1 }
    });
    return { status: count ? ('saved' as const) : ('stale' as const), key: stored.key, file: stored };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    const attempts = order.ttnPdfAttempts + 1;
    const giveUp = attempts >= env.SALESDRIVE_TTN_PDF_MAX_ATTEMPTS;
    const { count } = await prisma.order.updateMany({
      where: snapshot,
      data: {
        ttnPdfAttempts: attempts,
        ttnPdfLastError: message.slice(0, 1000),
        ttnPdfNextAt: giveUp ? null : new Date(Date.now() + backoffMs(attempts))
      }
    });
    if (!count) return { status: 'stale' as const };
    if (giveUp) {
      await tickets.raise({
        title: `Не удалось скачать PDF ТТН ${ttn} (CRM #${order.originalId})`,
        message: `${message}\nСсылка из настроек: ${ttnPdfUrl(ttn, template)}\nПопыток: ${attempts}`,
        source: 'BACKEND',
        severity: 'MEDIUM',
        orderId: order.id,
        dedupeKey: `order:${order.id}:ttn-pdf`
      });
    }
    if (opts.force) throw HttpError.badRequest(`Не удалось скачать PDF ТТН: ${message}`);
    return { status: 'error' as const, error: message, attempts, retryAt: giveUp ? null : new Date(Date.now() + backoffMs(attempts)) };
  }
}

/**
 * Ставит задание в очередь на скачивание PDF, если поставщику нужен файл ТТН.
 * Вызывается, когда у задания появилась/сменилась ТТН или назначился поставщик.
 */
export async function schedule(orderId: number) {
  if (!isTtnPdfEnabled()) return;
  const order = await prisma.order.findUnique({
    where: { id: orderId },
    select: {
      deliveryNumber: true,
      deliveryProvider: true,
      ttnFileKey: true,
      ttnMode: true,
      ttnFileRequired: true,
      deliveryMethod: { select: { ttnPdfUrl: true, ttnPdfCode: true } }
    }
  });
  if (!order?.deliveryNumber || order.ttnFileKey || order.ttnMode !== 'OWN_TTN' || !order.ttnFileRequired) return;
  const where = { id: orderId, deliveryNumber: order.deliveryNumber, ttnFileKey: null,
    ttnMode: order.ttnMode, ttnFileRequired: true };
  if (!pdfUrlTemplateFor(order)) {
    await prisma.order.updateMany({
      where,
      data: { ttnPdfLastError: `${NO_URL} - загрузите файл вручную` }
    });
    return;
  }
  // Попытка доступна сразу: её захватит либо немедленный запуск ниже, либо watchdog (захват атомарный)
  const { count } = await prisma.order.updateMany({
    where,
    data: { ttnPdfAttempts: 0, ttnPdfNextAt: new Date(), ttnPdfLastError: null }
  });
  if (!count) return;
  // Пробуем сразу, не задерживая ответ BAS
  setImmediate(() => {
    fetchForOrder(orderId).catch(err => console.error('[ttn-pdf] immediate fetch failed', err));
  });
}

/** Watchdog: повторы скачивания по расписанию */
export async function processDue(limit = 10) {
  if (!isTtnPdfEnabled()) return 0;
  const due = await prisma.order.findMany({
    where: {
      ttnPdfNextAt: { lte: new Date() },
      ttnFileKey: null,
      deliveryNumber: { not: null },
      ttnMode: 'OWN_TTN',
      ttnFileRequired: true
    },
    select: { id: true },
    orderBy: { ttnPdfNextAt: 'asc' },
    take: limit
  });
  for (const o of due) {
    await fetchForOrder(o.id).catch(err => console.error('[ttn-pdf] fetch failed', err));
  }
  return due.length;
}
