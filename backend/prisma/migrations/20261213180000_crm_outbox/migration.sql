-- CreateEnum
CREATE TYPE "crm_outbox_status" AS ENUM ('PENDING', 'SENT', 'FAILED');

-- CreateTable
CREATE TABLE "crm_outbox" (
    "id" SERIAL NOT NULL,
    "provider" TEXT NOT NULL DEFAULT 'salesdrive',
    "crm_id" TEXT NOT NULL,
    "order_id" INTEGER,
    "kind" TEXT NOT NULL,
    "data" JSONB NOT NULL,
    "status" "crm_outbox_status" NOT NULL DEFAULT 'PENDING',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "next_attempt_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "last_error" TEXT,
    "sent_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "crm_outbox_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "crm_outbox_status_next_attempt_at_idx" ON "crm_outbox"("status", "next_attempt_at");
CREATE INDEX "crm_outbox_crm_id_idx" ON "crm_outbox"("crm_id");

ALTER TABLE "crm_outbox" ADD CONSTRAINT "crm_outbox_order_id_fkey" FOREIGN KEY ("order_id") REFERENCES "orders"("id") ON DELETE SET NULL ON UPDATE CASCADE;
