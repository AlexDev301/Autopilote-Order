-- База товаров (плагин OpenCart product_lookup_api) и остатки на собственном складе.
-- 1) Новые статусы задания:
--    AWAITING_DECISION — товар есть на нашем складе, оператор решает: отправка от поставщика или со своего склада;
--    OWN_STOCK — отправка со своего склада, BAS задание не получает.
-- ADD VALUE не используется в этой же миграции (ограничение PostgreSQL) — только объявляется.
ALTER TYPE "task_status" ADD VALUE IF NOT EXISTS 'AWAITING_DECISION';
ALTER TYPE "task_status" ADD VALUE IF NOT EXISTS 'OWN_STOCK';

-- 2) Откуда отправляется заказ (решение оператора или автоматически — от поставщика)
CREATE TYPE "fulfillment_source" AS ENUM ('SUPPLIER', 'OWN_STOCK');

-- 3) Проверка заявки по базе товаров. Пока stock_checked_at пуст и проверка включена — задание не выдаётся BAS.
ALTER TABLE "orders"
  ADD COLUMN "stock_checked_at"     TIMESTAMP(3),
  ADD COLUMN "stock_check_attempts" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "stock_check_next_at"  TIMESTAMP(3),
  ADD COLUMN "stock_check_error"    TEXT,
  ADD COLUMN "fulfillment"          "fulfillment_source",
  ADD COLUMN "decided_by"           TEXT,
  ADD COLUMN "decided_at"           TIMESTAMP(3);

CREATE INDEX "orders_stock_check_idx" ON "orders"("task_status", "stock_checked_at", "stock_check_next_at");

-- 4) Что нашлось в базе по каждой позиции
ALTER TABLE "order_items"
  ADD COLUMN "base_status"     TEXT,          -- FOUND | NOT_FOUND | AMBIGUOUS
  ADD COLUMN "base_product_id" INTEGER,       -- product_id в базе (OpenCart)
  ADD COLUMN "base_sku"        TEXT,          -- верный артикул из базы (по нему BAS ищет у поставщика)
  ADD COLUMN "base_model"      TEXT,
  ADD COLUMN "base_name"       TEXT,
  ADD COLUMN "own_stock_qty"   INTEGER,       -- остаток на нашем складе (поле own_stock_qty)
  ADD COLUMN "base_candidates" JSONB,         -- если нашлось несколько товаров — краткий список для оператора
  ADD COLUMN "base_checked_at" TIMESTAMP(3);
