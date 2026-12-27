import { env } from '@/config/env';
import { CRM_TASK_STATUSES } from '@/modules/crm/crm-task-status';
import { authenticate } from '@/shared/middlewares/authenticate';
import { validate } from '@/shared/middlewares/validate';
import { HttpError } from '@/shared/errors/http-error';
import { Router } from 'express';
import { z } from 'zod';
import { buildChecklist } from './checklist.service';
import * as settings from './settings.service';
import * as buyerCheck from '@/modules/blackbox/buyer-check.service';
import { NP_PDF_CODE } from '@/modules/orders/ttn-pdf.service';
import { isConfigured as blackboxConfigured } from '@/modules/blackbox/blackbox.client';

const patchSchema = z.object({
  orderView: settings.orderViewSchema.partial().optional(),
  refusalMonitoring: settings.refusalMonitoringSchema.partial().optional(),
  blackbox: settings.blackboxSchema.partial().optional(),
  methodGroups: settings.methodGroupsSchema.partial().optional(),
  screenshotRotation: settings.screenshotRotationSchema.partial().optional(),
  crmStatuses: settings.crmStatusesSchema.partial().optional(),
  // Без значений по умолчанию: PATCH только с values не должен включать передачу обратно / сбрасывать skip
  crmTaskStatusValues: z
    .object({
      values: settings.crmTaskStatusValuesSchema.shape.values.unwrap().optional(),
      enabled: z.boolean().optional(),
      skip: z.array(z.string().max(40)).max(100).optional()
    })
    .optional()
});

export const settingsRouter = Router();

/** Настройки + справочники для формы. Один формат для GET и PATCH: клиент может сразу положить ответ в кэш */
async function settingsWithMeta() {
  return {
    ...(await settings.getAll()),
    meta: {
      crmStatusRoles: Object.entries(settings.CRM_STATUS_ROLES).map(([key, label]) => ({ key, label })),
      crmTaskStatuses: Object.entries(CRM_TASK_STATUSES).map(([code, s]) => ({ code, ...s })),
      // Задан ли ключ BlackBox в env (без него настройки BlackBox ни на что не влияют)
      blackboxConfigured: blackboxConfigured(),
      // Общая ссылка на PDF ТТН (SALESDRIVE_TTN_PDF_URL) - для подсказки и примера в «PDF ТТН по способам доставки»
      ttnPdfUrlTemplate: env.SALESDRIVE_TTN_PDF_URL,
      ttnPdfDefaultNpCode: NP_PDF_CODE
    }
  };
}

settingsRouter.get('/', authenticate({ allow: ['user'] }), async (_req, res) => {
  res.json(await settingsWithMeta());
});

/** Чек-лист настройки сервиса: что сделано, что нет */
settingsRouter.get('/checklist', authenticate({ allow: ['user'] }), async (_req, res) => {
  res.json(await buildChecklist());
});

/**
 * Частичное обновление групп настроек:
 * { "refusalMonitoring": {...}, "crmStatuses": { "items": [...] }, "crmTaskStatusValues": { "values": {...} } }
 */
settingsRouter.patch('/', authenticate({ allow: ['user'], roles: ['ADMIN'] }), validate({ body: patchSchema }), async (req, res) => {
  const body = req.validated.body as z.infer<typeof patchSchema>;
  const userId = req.auth?.type === 'user' ? req.auth.userId : undefined;
  if (body.crmTaskStatusValues?.values) {
    const bad = Object.keys(body.crmTaskStatusValues.values).filter(k => !(k in CRM_TASK_STATUSES));
    if (bad.length) throw HttpError.badRequest(`Неизвестные коды статусов: ${bad.join(', ')}`);
  }
  const badSkip = (body.crmTaskStatusValues?.skip ?? []).filter(k => !(k in CRM_TASK_STATUSES));
  if (badSkip.length) throw HttpError.badRequest(`Неизвестные коды статусов: ${badSkip.join(', ')}`);
  if (body.crmStatuses) await settings.update('crmStatuses', body.crmStatuses, userId);
  if (body.refusalMonitoring) await settings.update('refusalMonitoring', body.refusalMonitoring, userId);
  if (body.crmTaskStatusValues) await settings.update('crmTaskStatusValues', body.crmTaskStatusValues, userId);
  if (body.orderView) await settings.update('orderView', body.orderView, userId);
  if (body.methodGroups) await settings.update('methodGroups', body.methodGroups, userId);
  if (body.screenshotRotation) await settings.update('screenshotRotation', body.screenshotRotation, userId);
  if (body.blackbox) {
    await settings.update('blackbox', body.blackbox, userId);
    // Включили проверку - сразу проверить ожидающие задания
    buyerCheck.kick();
  }
  // Раньше ответ был без meta, и панель, положив его в кэш, падала на странице настроек
  res.json(await settingsWithMeta());
});
