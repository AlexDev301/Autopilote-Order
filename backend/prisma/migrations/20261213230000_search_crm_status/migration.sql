CREATE TYPE "fail_reason" AS ENUM ('OUT_OF_STOCK', 'PRICE_CHANGED', 'AUTH_FAILED', 'SITE_CHANGED', 'TTN_TIMEOUT', 'MARKETPLACE_FAILED', 'NO_RESPONSE', 'OTHER');

ALTER TABLE "suppliers_templates"
  ADD COLUMN "search_start_url" TEXT,
  ADD COLUMN "search_url_template" TEXT,
  ADD COLUMN "search_query_template" TEXT;

ALTER TABLE "orders"
  ADD COLUMN "fail_reason" "fail_reason",
  ADD COLUMN "crm_task_status" TEXT;

ALTER TABLE "order_items"
  ADD COLUMN "supplier_issue" TEXT,
  ADD COLUMN "supplier_price" DECIMAL(10,2);

ALTER TABLE "crm_sync_state" ADD COLUMN "task_status_values" JSONB;
