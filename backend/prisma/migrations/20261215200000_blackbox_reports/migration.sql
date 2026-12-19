-- Отзывы о покупателях, отправленные нами в BlackBox (API v2, method=add): видно в заказе, повторно не отправляем
CREATE TABLE "blackbox_reports" (
  "id"          SERIAL PRIMARY KEY,
  "order_id"    INTEGER REFERENCES "orders"("id") ON DELETE SET NULL,
  "ttn"         TEXT NOT NULL,
  "phone_hash"  TEXT NOT NULL,              -- слепой индекс телефона, сам телефон - в зашифрованном payload
  "type_track"  INTEGER NOT NULL,           -- 1 - Нова пошта, 4 - Delivery
  "cost"        DECIMAL(12, 2),
  "payload"     TEXT NOT NULL,              -- отправленные поля (ФИО, телефон, комментарий...), зашифровано
  "request_id"  TEXT,
  "created_by"  TEXT NOT NULL,
  "created_at"  TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE UNIQUE INDEX "blackbox_reports_ttn_key" ON "blackbox_reports"("ttn");
CREATE INDEX "blackbox_reports_order_id_idx" ON "blackbox_reports"("order_id");
