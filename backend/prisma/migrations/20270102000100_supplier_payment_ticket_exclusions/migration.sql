ALTER TABLE "supplies"
  ADD COLUMN "payment_ticket_exclusions" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];
