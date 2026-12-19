-- Проверка покупателя по чёрному списку BlackBox (blackbox.net.ua) перед выдачей задания BAS.
-- Пока проверка включена (BLACKBOX_API_KEY) и buyer_checked_at пуст — задание не выдаётся BAS.

-- Почему задание ждёт решения оператора: OWN_STOCK (товар на нашем складе), BUYER_RISK (покупатель в BlackBox).
-- Причин может быть несколько. Для заданий, которые уже ждут решения, причина — склад (до этой миграции другой не было).
ALTER TABLE "orders"
  ADD COLUMN "decision_reasons"     TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  ADD COLUMN "buyer_checked_at"     TIMESTAMP(3),
  ADD COLUMN "buyer_check_attempts" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "buyer_check_next_at"  TIMESTAMP(3),
  ADD COLUMN "buyer_check_error"    TEXT,
  -- CLEAN — не найден, FLAGGED — найден в BlackBox, SKIPPED — проверка пропущена (нет телефона, вручную, не наложка)
  ADD COLUMN "buyer_risk"           TEXT,
  -- Отчёт BlackBox (ФИО, телефон, невыкупы) — ПДн, зашифрован (AES-256-GCM)
  ADD COLUMN "buyer_report"         TEXT;

UPDATE "orders" SET "decision_reasons" = ARRAY['OWN_STOCK'] WHERE "task_status" = 'AWAITING_DECISION';

CREATE INDEX "orders_buyer_check_idx" ON "orders"("task_status", "buyer_checked_at", "buyer_check_next_at");

-- Кэш ответов BlackBox по телефону: число запросов в BlackBox ограничено (count_query),
-- повторные заказы того же покупателя не тратят запросы в течение BLACKBOX_CACHE_HOURS
CREATE TABLE "buyer_checks" (
  "id"          SERIAL PRIMARY KEY,
  "phone_hash"  TEXT NOT NULL,             -- слепой индекс телефона (HMAC), сам телефон не хранится
  "found"       BOOLEAN NOT NULL,
  "tracks"      INTEGER NOT NULL DEFAULT 0,
  "total_cost"  DECIMAL(12, 2),
  "report"      TEXT,                      -- зашифрованный отчёт (ПДн)
  "checked_at"  TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE UNIQUE INDEX "buyer_checks_phone_hash_key" ON "buyer_checks"("phone_hash");
