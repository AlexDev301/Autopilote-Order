-- An empty list preserves existing subscriptions and severity thresholds.
ALTER TABLE "telegram_links" ADD COLUMN "muted_kinds" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];
