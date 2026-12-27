-- Nullable observations only. Historical orders retain their current state.
ALTER TABLE "orders"
  ADD COLUMN IF NOT EXISTS "shipment_confirmed_at" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "refusal_shipment" TEXT,
  ADD COLUMN IF NOT EXISTS "refusal_manual_by" INTEGER,
  ADD COLUMN IF NOT EXISTS "manual_task_change" JSONB;
