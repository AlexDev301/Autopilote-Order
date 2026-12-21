-- Keep previous behavior until an administrator explicitly opts out for a template.
ALTER TABLE "suppliers_templates" ADD COLUMN "requires_balance" BOOLEAN NOT NULL DEFAULT true;
-- Snapshot the decision on claim. Never infer it from a later template version.
ALTER TABLE "orders" ADD COLUMN "balance_exempt" BOOLEAN NOT NULL DEFAULT false;

-- Per-supplier overrides are opt-in, intervals match the previous constants.
ALTER TABLE "supplies"
  ADD COLUMN "cod_balance_required" BOOLEAN,
  ADD COLUMN "cod_payment_crm_ids" INTEGER[] NOT NULL DEFAULT ARRAY[]::INTEGER[],
  ADD COLUMN "balance_fresh_min" INTEGER NOT NULL DEFAULT 15,
  ADD COLUMN "balance_retry_min" INTEGER NOT NULL DEFAULT 2,
  ADD COLUMN "muted_balance_alerts" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];
