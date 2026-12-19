import { authenticate } from '@/shared/middlewares/authenticate';
import { validate } from '@/shared/middlewares/validate';
import { itemIdParamsSchema, type ItemIdParams } from '@/shared/schemas/search.schemas';
import { Router } from 'express';
import { z } from 'zod';
import * as plan from './plan.service';
import { claimTokenFromHeader } from '@/modules/orders/orders.controller';
import { ACTIONS, CONDITIONS, PAGE_TYPES, SCREENSHOTS } from './templates.meta';
import { mismatchSchema, saveTemplateSchema, templateKindSchema, templateVariantSchema, type MismatchDto, type SaveTemplateDto } from './templates.schema';
import * as templates from './templates.service';

const versionParams = z.object({
  id: z.coerce.number().int().positive(),
  templateId: z.coerce.number().int().positive()
});

// kind: ORDER (по умолчанию) - оформление; STATUS / TTN - шаблоны мониторинга заказа у поставщика
const variantQuery = z.object({ appliesTo: templateVariantSchema.optional(), kind: templateKindSchema.optional() });
const kindQuery = z.object({ kind: templateKindSchema.optional() });
const variantParams = z.object({ id: z.coerce.number().int().positive(), appliesTo: templateVariantSchema });

const read = authenticate({ scopes: ['suppliers:read'] });
const admin = authenticate({ allow: ['user'], roles: ['ADMIN'] });

/** /api/templates - справочники конструктора */
export const templatesMetaRouter = Router();
templatesMetaRouter.get('/meta', read, (_req, res) => {
  res.json({
    pageTypes: Object.entries(PAGE_TYPES).map(([key, label]) => ({ key, label })),
    actions: Object.entries(ACTIONS).map(([key, label]) => ({ key, label })),
    conditions: Object.entries(CONDITIONS).map(([key, label]) => ({ key, label })),
    // Скриншот шага: до / после выполнения
    screenshots: Object.entries(SCREENSHOTS).map(([key, label]) => ({ key, label })),
    selectorTypes: ['CSS', 'XPATH'],
    valueSources: plan.sourcesList(),
    phoneFormats: ['international', 'plus', 'local'],
    // Частые клавиши для закрытия всплывающих окон (closeKey)
    popupCloseKeys: ['Escape', 'Enter']
  });
});

/** /api/suppliers/:id/template - конструктор шаблона поставщика */
export const supplierTemplateRouter = Router({ mergeParams: true });
// Активный шаблон варианта (?appliesTo=OWN_TTN; по умолчанию - универсальный ALWAYS)
supplierTemplateRouter.get('/', read, validate({ params: itemIdParamsSchema, query: variantQuery }), async (req, res) => {
  const { appliesTo, kind } = req.validated.query as z.infer<typeof variantQuery>;
  res.json(await templates.getActive((req.validated.params as ItemIdParams).id, appliesTo, kind));
});
// Обзор вариантов: какие шаблоны есть, какой получит BAS в каждом варианте отправки, чего не хватает
supplierTemplateRouter.get('/variants', read, validate({ params: itemIdParamsSchema }), async (req, res) => {
  res.json(await templates.getVariants((req.validated.params as ItemIdParams).id));
});
// Отключить вариант (версии остаются в истории; задания пойдут по универсальному шаблону)
supplierTemplateRouter.delete('/variants/:appliesTo', admin, validate({ params: variantParams, query: kindQuery }), async (req, res) => {
  const p = req.validated.params as z.infer<typeof variantParams>;
  const { kind } = req.validated.query as z.infer<typeof kindQuery>;
  res.json(await templates.deactivateVariant(p.id, p.appliesTo, kind));
});
supplierTemplateRouter.put(
  '/',
  admin,
  validate({ params: itemIdParamsSchema, body: saveTemplateSchema }),
  async (req, res) => {
    const userId = req.auth?.type === 'user' ? req.auth.userId : undefined;
    res.json(await templates.save((req.validated.params as ItemIdParams).id, req.validated.body as SaveTemplateDto, userId));
  }
);
supplierTemplateRouter.get('/versions', read, validate({ params: itemIdParamsSchema, query: variantQuery }), async (req, res) => {
  const { appliesTo, kind } = req.validated.query as z.infer<typeof variantQuery>;
  res.json(await templates.listVersions((req.validated.params as ItemIdParams).id, appliesTo, kind ?? (appliesTo ? 'ORDER' : undefined)));
});
supplierTemplateRouter.get('/versions/:templateId', read, validate({ params: versionParams }), async (req, res) => {
  const p = req.validated.params as z.infer<typeof versionParams>;
  res.json(await templates.getVersion(p.id, p.templateId));
});
supplierTemplateRouter.post('/versions/:templateId/activate', admin, validate({ params: versionParams }), async (req, res) => {
  const p = req.validated.params as z.infer<typeof versionParams>;
  res.json(await templates.activate(p.id, p.templateId));
});

// Удаление версий: активную удалить нельзя (409), в массовом удалении активные пропускаются
supplierTemplateRouter.delete('/versions/:templateId', admin, validate({ params: versionParams }), async (req, res) => {
  const p = req.validated.params as z.infer<typeof versionParams>;
  res.json(await templates.deleteVersion(p.id, p.templateId));
});
const deleteVersionsBody = z.object({ ids: z.array(z.number().int().positive()).min(1).max(500) });
supplierTemplateRouter.post(
  '/versions/delete',
  admin,
  validate({ params: itemIdParamsSchema, body: deleteVersionsBody }),
  async (req, res) => {
    const { ids } = req.validated.body as z.infer<typeof deleteVersionsBody>;
    res.json(await templates.deleteVersions((req.validated.params as ItemIdParams).id, ids));
  }
);
const cleanupBody = z.object({
  keepLast: z.number().int().min(0).max(100),
  appliesTo: templateVariantSchema.optional(),
  kind: templateKindSchema.optional()
});
supplierTemplateRouter.post(
  '/versions/cleanup',
  admin,
  validate({ params: itemIdParamsSchema, body: cleanupBody }),
  async (req, res) => {
    const b = req.validated.body as z.infer<typeof cleanupBody>;
    res.json(await templates.cleanupVersions((req.validated.params as ItemIdParams).id, b.keepLast, b.appliesTo, b.kind ?? (b.appliesTo ? 'ORDER' : undefined)));
  }
);

/** /api/orders/:id/plan и /template-mismatch - для BAS */
export const orderPlanRouter = Router({ mergeParams: true });
// ?kind=STATUS / TTN - план проверки заказа у поставщика по шаблону мониторинга (предпросмотр в панели)
orderPlanRouter.get('/plan', authenticate({ scopes: ['orders:read'] }), validate({ params: itemIdParamsSchema, query: kindQuery }), async (req, res) => {
  const { kind } = req.validated.query as z.infer<typeof kindQuery>;
  res.json(await plan.buildPlan((req.validated.params as ItemIdParams).id, req.auth, { kind }));
});
orderPlanRouter.post(
  '/template-mismatch',
  authenticate({ scopes: ['orders:write', 'tickets:write'] }),
  validate({ params: itemIdParamsSchema, body: mismatchSchema }),
  async (req, res) => {
    const dto = req.validated.body as MismatchDto;
    const claimToken = dto.claimToken ?? claimTokenFromHeader(req);
    res.status(201).json(await plan.reportMismatch((req.validated.params as ItemIdParams).id, { ...dto, claimToken }, req.auth));
  }
);
