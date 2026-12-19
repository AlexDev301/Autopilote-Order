CREATE TABLE "app_settings" (
    "key" TEXT NOT NULL,
    "value" JSONB NOT NULL,
    "updated_by_id" INTEGER,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "app_settings_pkey" PRIMARY KEY ("key")
);

CREATE TYPE "refusal_stage" AS ENUM ('BEFORE_SUPPLIER', 'DURING_PLACEMENT', 'AFTER_SUPPLIER', 'AFTER_TTN');

ALTER TABLE "orders"
  ADD COLUMN "refused_at" TIMESTAMP(3),
  ADD COLUMN "refusal_stage" "refusal_stage",
  ADD COLUMN "rejection_reason_id" INTEGER;

ALTER TABLE "crm_sync_state"
  ADD COLUMN "monitor_cursor" TIMESTAMP(3),
  ADD COLUMN "monitor_last_run_at" TIMESTAMP(3),
  ADD COLUMN "monitor_last_error" TEXT;
