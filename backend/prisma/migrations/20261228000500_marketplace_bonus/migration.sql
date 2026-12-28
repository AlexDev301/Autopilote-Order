ALTER TABLE "marketplace_accounts"
  ADD COLUMN "bonus_enabled" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "bonus_threshold" DECIMAL(14,2),
  ADD COLUMN "bonus_notify_empty" BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN "bonus_gate" TEXT NOT NULL DEFAULT 'LOW',
  ADD COLUMN "bonus_balance" DECIMAL(14,2),
  ADD COLUMN "bonus_at" TIMESTAMP(3),
  ADD COLUMN "bonus_level" TEXT NOT NULL DEFAULT 'OK';
