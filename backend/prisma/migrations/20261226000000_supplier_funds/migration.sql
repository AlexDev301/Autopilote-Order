-- Nullable additions only. Existing order statuses and amounts are unchanged.
BEGIN;
ALTER TABLE "order_items"
  ADD COLUMN "purchase_price" DECIMAL(14,4),
  ADD COLUMN "purchase_checked_at" TIMESTAMP(3);
ALTER TABLE "supplies"
  ADD COLUMN "balance_probe_at" TIMESTAMP(3),
  ADD COLUMN "balance_probe_token" TEXT;
COMMIT;
