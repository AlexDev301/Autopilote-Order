import * as crmSync from '@/modules/crm/crm-sync.service';
import * as stockCheck from '@/modules/product-lookup/stock-check.service';
import * as buyerCheck from '@/modules/blackbox/buyer-check.service';
import * as calls from '@/modules/calls/call-list.service';
import { HttpError } from '@/shared/errors/http-error';
import { hasScopes } from '@/modules/api-keys/api-key.scopes';
import { z } from 'zod';
import type { ItemIdParams } from '@/shared/schemas/search.schemas';
import type { Request, RequestHandler } from 'express';
import type {
  ClaimDto,
  DecisionDto,
  ListOrdersQuery,
  MarketplaceResultDto,
  PlacementResultDto,
  TtnDto,
  UnavailableDto,
  UpdateOrderDto,
  CallDto
} from './orders.schema';
import * as ordersService from './orders.service';
import * as ttnPdf from './ttn-pdf.service';
import { buildPlan } from '@/modules/templates/plan.service';

/** X-Claim-Token (если передан) - должен быть UUID */
export function claimTokenFromHeader(req: Parameters<RequestHandler>[0]): string | undefined {
  const h = req.get('x-claim-token')?.trim();
  if (!h) return undefined;
  if (!z.uuid().safeParse(h).success) throw HttpError.badRequest('X-Claim-Token должен быть UUID');
  return h;
}

/** Токен из тела имеет приоритет над заголовком */
function withToken<T extends { claimToken?: string }>(req: Parameters<RequestHandler>[0]): T {
  const dto = req.validated.body as T;
  return { ...dto, claimToken: dto.claimToken ?? claimTokenFromHeader(req) };
}

const id = (req: Parameters<RequestHandler>[0]) => (req.validated.params as ItemIdParams).id;
/** includeRaw=true (исходный JSON CRM с ПДн): API-ключу нужен scope orders:raw, пользователю - роль ADMIN */
const includeRaw = (req: Parameters<RequestHandler>[0]) => {
  const raw = Boolean((req.validated.query as { includeRaw?: boolean } | undefined)?.includeRaw);
  if (!raw) return false;
  const auth = req.auth;
  const allowed = auth?.type === 'apiKey' ? hasScopes(auth.scopes, ['orders:raw']) : auth?.role === 'ADMIN';
  if (!allowed) throw HttpError.forbidden('includeRaw: нужен scope orders:raw (API-ключ) или роль ADMIN');
  return true;
};

export const list: RequestHandler = async (req, res) => {
  const q = req.validated.query as ListOrdersQuery;
  res.json(await ordersService.list({ ...q, includeRaw: includeRaw(req) }, req.auth));
};

export const stats: RequestHandler = async (_req, res) => {
  res.json(await ordersService.stats());
};

export const getById: RequestHandler = async (req, res) => {
  res.json(await ordersService.getById(id(req), includeRaw(req), req.auth?.type === 'user', req.auth));
};

export const getByCrmId: RequestHandler = async (req, res) => {
  const { crmId } = req.validated.params as { crmId: string };
  res.json(await ordersService.getByCrmId(crmId, includeRaw(req), req.auth?.type === 'user', req.auth));
};

export const claim: RequestHandler = async (req, res) => {
  const order = await ordersService.claimNext(req.validated.body as ClaimDto, req.auth);
  if (!order) {
    res.status(204).end();
    return;
  }
  // Сразу отдаём план заполнения сайта поставщика (если шаблон есть)
  const plan = await buildPlan(order.id, req.auth).catch(err => ({ error: err instanceof Error ? err.message : String(err) }));
  res.json({ ...order, plan });
};

export const placementResult: RequestHandler = async (req, res) => {
  res.json(await ordersService.reportPlacement(id(req), withToken<PlacementResultDto>(req), req.auth));
};

export const setTtn: RequestHandler = async (req, res) => {
  res.json(await ordersService.setTtn(id(req), withToken<TtnDto>(req), req.auth));
};

export const marketplaceResult: RequestHandler = async (req, res) => {
  res.json(await ordersService.reportMarketplace(id(req), withToken<MarketplaceResultDto>(req), req.auth));
};

export const update: RequestHandler = async (req, res) => {
  res.json(await ordersService.update(id(req), req.validated.body as UpdateOrderDto, actorOf(req)));
};

/** Повторно загрузить заявку из CRM (кнопка «Обновить из CRM» в карточке задания и боте) */
export const resyncFromCrm: RequestHandler = async (req, res) => {
  const order = await ordersService.getById(id(req));
  const result = await crmSync.resyncOne(order.originalId);
  res.json({ outcome: result.outcome, itemsUpdated: result.itemsUpdated === true, order: await ordersService.getById(id(req)) });
};

export const resumeTtnWait: RequestHandler = async (req, res) => {
  const { hours } = req.validated.body as { hours?: number };
  res.json(await ordersService.resumeTtnWait(id(req), hours));
};

export const retry: RequestHandler = async (req, res) => {
  const { force, confirmNoOrder } = req.validated.body as { force: boolean; confirmNoOrder: boolean };
  res.json(await ordersService.retry(id(req), force, actorOf(req), confirmNoOrder));
};

/** Роль пользователя панели (для проверки права на force) */
function actorOf(req: Request): ordersService.OrderActor | undefined {
  return req.auth?.type === 'user' ? { role: req.auth.role } : undefined;
}

export const heartbeat: RequestHandler = async (req, res) => {
  const { claimToken, step, vars, balance, beforeSubmit } = withToken<{
    beforeSubmit?: boolean;
    claimToken?: string;
    step?: string;
    vars?: Record<string, unknown>;
    balance?: number | string;
  }>(req);
  res.json(await ordersService.heartbeat(id(req), claimToken, { step, vars, balance, beforeSubmit }));
};

export const fetchTtnPdf: RequestHandler = async (req, res) => {
  const result = await ttnPdf.fetchForOrder(id(req), { force: true });
  res.json({ ...result, order: await ordersService.getById(id(req)) });
};

/** 302 на PDF ТТН (S3 или внешний URL) */
export const downloadTtnFile: RequestHandler = async (req, res) => {
  const order = await ordersService.getById(id(req));
  if (!order.ttnFileDownloadUrl) throw HttpError.notFound('Файл ТТН ещё не получен');
  // Редиректим только на свой файл в S3; внешнюю ссылку отдаём как есть (без открытого редиректа)
  if (!order.ttnFileKey) {
    res.json({ url: order.ttnFileDownloadUrl });
    return;
  }
  res.redirect(302, order.ttnFileDownloadUrl);
};

export const unavailable: RequestHandler = async (req, res) => {
  res.json(await ordersService.reportUnavailable(id(req), withToken<UnavailableDto>(req), req.auth));
};

export const uploadTtnFile: RequestHandler = async (req, res) => {
  if (!req.file) throw HttpError.badRequest('Передайте PDF в поле "file" (multipart/form-data)');
  res.status(201).json(
    await ordersService.attachTtnFile(
      id(req),
      { buffer: req.file.buffer, originalName: req.file.originalname },
      req.auth,
      // multipart: поле claimToken в форме или заголовок X-Claim-Token
      (typeof req.body?.claimToken === 'string' && z.uuid().safeParse(req.body.claimToken).success ? req.body.claimToken : undefined) ??
        claimTokenFromHeader(req)
    )
  );
};

// ---------------------------------------------------------------------------
// База товаров и решение по складу
// ---------------------------------------------------------------------------

const decisionActor = (req: Request) => (req.auth?.type === 'user' ? { id: req.auth.userId, username: req.auth.username } : undefined);

/** Решение по заданию, ждущему оператора (склад и/или BlackBox): от поставщика (BAS) или со своего склада */
export const decide: RequestHandler = async (req, res) => {
  await stockCheck.decide(id(req), req.validated.body as DecisionDto, decisionActor(req));
  res.json(await ordersService.getById(id(req), false, true));
};

/** Перепроверить товары по базе и остатки склада */
export const recheckStock: RequestHandler = async (req, res) => {
  await stockCheck.recheck(id(req));
  res.json(await ordersService.getById(id(req), false, true));
};

/** Пропустить проверку по базе (база недоступна, а заказ нужно отправить) */
export const skipStockCheck: RequestHandler = async (req, res) => {
  await stockCheck.skip(id(req), decisionActor(req));
  res.json(await ordersService.getById(id(req), false, true));
};

/** Перепроверить покупателя в BlackBox (мимо кэша) */
export const recheckBuyer: RequestHandler = async (req, res) => {
  await buyerCheck.recheck(id(req));
  res.json(await ordersService.getById(id(req), false, true));
};

/** Пропустить проверку покупателя (BlackBox недоступен, а заказ нужно отправить) */
export const skipBuyerCheck: RequestHandler = async (req, res) => {
  await buyerCheck.skip(id(req), decisionActor(req));
  res.json(await ordersService.getById(id(req), false, true));
};

/** Обзвон: статус звонка покупателю и заметка */
export const setCall: RequestHandler = async (req, res) => {
  await calls.setCall(id(req), req.validated.body as CallDto, decisionActor(req));
  res.json(await ordersService.getById(id(req), false, true));
};
