import { marketsRouter } from '@/modules/marketplaces/routes';
import { checksRouter } from '@/modules/orders/checks.routes';
import { serviceOrdersRouter } from '@/modules/service-orders/service-orders.routes';
import { aiRouter } from '@/modules/ai/ai.routes';
import { apiKeysRouter } from '@/modules/api-keys/api-keys.routes';
import { authRouter } from '@/modules/auth/auth.routes';
import { crmRouter } from '@/modules/crm/crm.routes';
import { deliveryMethodsRouter } from '@/modules/delivery-methods/delivery-method.routes';
import { novaposhtaRouter } from '@/modules/delivery-methods/novaposhta.routes';
import { ordersRouter } from '@/modules/orders/orders.routes';
import { paymentMethodsRouter } from '@/modules/payment-methods/payment-methods.routes';
import { filesRouter } from '@/modules/files/files.routes';
import { suppliersRouter } from '@/modules/suppliers/suppliers.routes';
import { telegramRouter } from '@/modules/telegram/telegram.routes';
import { settingsRouter } from '@/modules/settings/settings.routes';
import { productLookupRouter } from '@/modules/product-lookup/product-lookup.routes';
import { blackboxRouter } from '@/modules/blackbox/blackbox.routes';
import { analyticsRouter } from '@/modules/analytics/analytics.routes';
import { orderPlanRouter, supplierTemplateRouter, templatesMetaRouter } from '@/modules/templates/templates.routes';
import { productsRouter } from '@/modules/products/products.routes';
import { ticketsRouter } from '@/modules/tickets/tickets.routes';
import { usersRouter } from '@/modules/users/users.routes';
import type { ApiKeyScope } from '@/modules/api-keys/api-key.scopes';
import { authenticate, optionalUser } from '@/shared/middlewares/authenticate';
import { checkS3 } from '@/lib/s3';
import { Router, type RequestHandler } from 'express';

import { runnersRouter } from '@/modules/runners/runners.routes';

export const router = Router();
router.use('/runners', runnersRouter);

/** GET/HEAD требуют <area>:read, остальные методы - <area>:write */
const scoped = (area: 'products' | 'dictionaries'): RequestHandler => {
  const read = authenticate({ scopes: [`${area}:read` as ApiKeyScope] });
  const write = authenticate({ scopes: [`${area}:write` as ApiKeyScope] });
  return (req, res, next) => (req.method === 'GET' || req.method === 'HEAD' ? read : write)(req, res, next);
};

router.get('/health', optionalUser, async (req, res) => {
  // ?deep=1 - проверить и доступ к S3 (только для вошедших пользователей; иначе параметр игнорируется)
  const s3 = req.query.deep && req.auth ? await checkS3() : undefined;
  res.json({ status: 'ok', ...(s3 && { s3 }) });
});

// Публичное (внутри - свои проверки)
router.use('/auth', authRouter);
router.use('/api-keys', apiKeysRouter);
router.use('/telegram', telegramRouter);

// Защищённое
router.use('/users', usersRouter);
router.use('/settings', settingsRouter);
router.use('/product-lookup', productLookupRouter);
router.use('/blackbox', blackboxRouter);
router.use('/analytics', analyticsRouter);
router.use('/orders/:id', orderPlanRouter);
router.use('/checks', checksRouter);
router.use('/orders', ordersRouter);
router.use('/marketplaces', marketsRouter);
router.use('/tickets', ticketsRouter);
router.use('/crm', crmRouter);
router.use('/service-orders', serviceOrdersRouter);
router.use('/files', filesRouter);
router.use('/suppliers/:id/template', supplierTemplateRouter);
router.use('/suppliers', suppliersRouter);
router.use('/templates', templatesMetaRouter);
router.use('/ai', aiRouter);
router.use('/products', scoped('products'), productsRouter);
router.use('/payment-methods', scoped('dictionaries'), paymentMethodsRouter);
router.use('/delivery-methods', scoped('dictionaries'), deliveryMethodsRouter);
// Справочник отделений Новой почты (панель)
router.use('/novaposhta', novaposhtaRouter);
