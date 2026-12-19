ALTER TABLE "orders"
  ADD COLUMN "ttn_pdf_attempts" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "ttn_pdf_next_at" TIMESTAMP(3),
  ADD COLUMN "ttn_pdf_last_error" TEXT;

CREATE INDEX "orders_ttn_pdf_next_at_idx" ON "orders"("ttn_pdf_next_at");
