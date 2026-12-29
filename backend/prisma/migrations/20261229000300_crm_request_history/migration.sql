-- Existing rows still count towards the rolling limits. Do not rewrite historical traffic.
ALTER TABLE "crm_request_log"
  ADD COLUMN "operation" TEXT,
  ADD COLUMN "manual" BOOLEAN,
  ADD COLUMN "crm_id" TEXT,
  ADD COLUMN "request_page" INTEGER,
  ADD COLUMN "attempt" INTEGER,
  ADD COLUMN "outcome" TEXT;
