CREATE TABLE "marketplace_accounts" (
  "id" SERIAL NOT NULL PRIMARY KEY,
  "name" TEXT NOT NULL,
  "site_key" TEXT,
  "runner_id" INTEGER NOT NULL,
  "credentials" TEXT NOT NULL,
  "template" JSONB NOT NULL,
  "enabled" BOOLEAN NOT NULL DEFAULT true,
  "interval_min" INTEGER NOT NULL,
  "threshold" DECIMAL(14,2),
  "balance" DECIMAL(14,2),
  "balance_at" TIMESTAMP(3),
  "level" TEXT NOT NULL DEFAULT 'OK',
  "history" JSONB NOT NULL DEFAULT '[]',
  "error" TEXT,
  "checked_at" TIMESTAMP(3),
  "next_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "lease_hash" TEXT,
  "lease_until" TIMESTAMP(3),
  "revision" INTEGER NOT NULL DEFAULT 1
);
CREATE INDEX "marketplace_accounts_runner_id_enabled_next_at_idx"
ON "marketplace_accounts"("runner_id", "enabled", "next_at");
