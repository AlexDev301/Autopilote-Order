-- Existing suppliers remain opted out. Keep the alert state across server restarts.
ALTER TABLE "supplies"
  ADD COLUMN "balance_alert_threshold" DECIMAL(14,2),
  ADD COLUMN "balance_alerted_at" TIMESTAMP(3);
