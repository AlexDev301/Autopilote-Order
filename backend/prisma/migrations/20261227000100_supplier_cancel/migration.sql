ALTER TYPE "template_kind" ADD VALUE IF NOT EXISTS 'CANCEL';
ALTER TABLE "supplier_statuses" ADD COLUMN "can_cancel" BOOLEAN NOT NULL DEFAULT false;
CREATE TABLE "supplier_cancellations" (
  "order_id" INTEGER PRIMARY KEY REFERENCES "orders"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "supplier_id" INTEGER NOT NULL, "supplier_order_id" TEXT NOT NULL,
  "placed_at" TIMESTAMP(3) NOT NULL, "template_id" INTEGER NOT NULL,
  "state" TEXT NOT NULL DEFAULT 'PENDING', "token" TEXT, "owner" TEXT,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX "supplier_cancellations_state_created_at_idx" ON "supplier_cancellations"("state","created_at");
