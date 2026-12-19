-- Этап 1: токен выдачи задания + кто снял задание
ALTER TABLE "orders"
  ADD COLUMN "claim_token" TEXT,
  ADD COLUMN "canceled_by" TEXT;

-- TODO(review): для истории считаем все текущие снятые задания (без отказа покупателя) снятыми из CRM —
-- это сохраняет прежнее поведение (вернутся в очередь, если в CRM снова поставят «Автозамовлення»).
UPDATE "orders" SET "canceled_by" = 'CRM' WHERE "task_status" = 'CANCELED' AND "refused_at" IS NULL;
UPDATE "orders" SET "canceled_by" = 'REFUSAL' WHERE "task_status" = 'CANCELED' AND "refused_at" IS NOT NULL;
