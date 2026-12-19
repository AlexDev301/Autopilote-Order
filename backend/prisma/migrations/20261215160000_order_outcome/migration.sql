-- Исход заказа после отправки: покупатель забрал (DELIVERED) или возврат / не забрал (RETURNED).
-- Узнаём по статусу заявки в CRM: статусы с ролями DELIVERED / RETURNED в справочнике «Статусы CRM».
ALTER TABLE "orders"
  ADD COLUMN "outcome"    TEXT,
  ADD COLUMN "outcome_at" TIMESTAMP(3);

CREATE INDEX "orders_outcome_idx" ON "orders"("outcome", "outcome_at");

-- Курсор отслеживания исходов (отдельный опрос SalesDrive, как у мониторинга отказов)
ALTER TABLE "crm_sync_state"
  ADD COLUMN "outcome_cursor"      TIMESTAMP(3),
  ADD COLUMN "outcome_last_run_at" TIMESTAMP(3),
  ADD COLUMN "outcome_last_error"  TEXT;
