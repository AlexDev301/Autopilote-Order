ALTER TABLE "orders"
  ADD COLUMN "supplier_ttn_seen" TEXT,
  ADD COLUMN "supplier_ttn_checked_at" TIMESTAMP(3),
  ADD COLUMN "supplier_status_checked_at" TIMESTAMP(3),
  ADD COLUMN "supplier_ttn_review" JSONB,
  ADD COLUMN "supplier_ttn_accepted" JSONB,
  ADD COLUMN "manual_ttn_check" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "manual_status_check" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "supplier_ttn_check_error" TEXT,
  ADD COLUMN "supplier_status_check_error" TEXT;
