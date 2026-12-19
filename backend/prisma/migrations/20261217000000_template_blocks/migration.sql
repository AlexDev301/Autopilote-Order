-- Блоки шаблона: посчитать элементы, повторить блок, условный блок, для каждого товара, сверка корзины
ALTER TYPE "selector_action" ADD VALUE IF NOT EXISTS 'COUNT';
ALTER TYPE "selector_action" ADD VALUE IF NOT EXISTS 'REPEAT';
ALTER TYPE "selector_action" ADD VALUE IF NOT EXISTS 'IF';
ALTER TYPE "selector_action" ADD VALUE IF NOT EXISTS 'FOR_EACH_ITEM';
ALTER TYPE "selector_action" ADD VALUE IF NOT EXISTS 'VERIFY_CART';

-- Корзина у поставщика не совпала с заказом (товары / количество) - BAS не оформляет заказ
ALTER TYPE "fail_reason" ADD VALUE IF NOT EXISTS 'CART_MISMATCH';

ALTER TABLE "suppliers_forms_selectors"
  -- Шаг внутри блока (REPEAT / IF / FOR_EACH_ITEM): ссылка на шаг-блок
  ADD COLUMN "parent_id"  INTEGER REFERENCES "suppliers_forms_selectors"("id") ON DELETE CASCADE,
  -- Скриншот: NONE / BEFORE / AFTER / BOTH (до или после выполнения шага)
  ADD COLUMN "screenshot" TEXT NOT NULL DEFAULT 'NONE';
CREATE INDEX "suppliers_forms_selectors_parent_id_idx" ON "suppliers_forms_selectors"("parent_id");

ALTER TABLE "supplies"
  -- Приставка артикула в нашей базе, которой нет на сайте поставщика: «Jam331 (OD)» -> «Jam331». Можно несколько через запятую
  ADD COLUMN "sku_suffix"    TEXT,
  -- Оплата поставщику: NONE - не платим при заказе, BALANCE - списывается с баланса, REQUISITES - платим по реквизитам
  ADD COLUMN "payment_mode"  TEXT NOT NULL DEFAULT 'NONE',
  -- Заметка по оплате (реквизиты, условия) - видна в плане BAS и в тикете «оплатить поставщику»
  ADD COLUMN "payment_note"  TEXT;

ALTER TABLE "orders"
  -- Значения, которые BAS передал в сервис (READ / COUNT с report): {"cartCount": 5, "paymentDetails": "..."}
  ADD COLUMN "bas_vars"      JSONB,
  -- Какой шаг BAS выполняет сейчас (из heartbeat) - для панели
  ADD COLUMN "bas_step"      TEXT,
  ADD COLUMN "bas_step_at"   TIMESTAMP(3);
