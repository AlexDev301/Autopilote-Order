-- Поставщик: варианты комментария по кругу, авто-пауза после N ошибок подряд, интервалы мониторинга
ALTER TABLE "supplies"
  ADD COLUMN "comment_variants" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  ADD COLUMN "comment_rotate" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "comment_cursor" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "fail_streak_limit" INTEGER,
  ADD COLUMN "fail_streak" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "paused_at" TIMESTAMP(3),
  ADD COLUMN "pause_reason" TEXT,
  ADD COLUMN "status_check_interval_min" INTEGER NOT NULL DEFAULT 60,
  ADD COLUMN "status_check_days" INTEGER NOT NULL DEFAULT 14,
  ADD COLUMN "ttn_check_interval_min" INTEGER NOT NULL DEFAULT 30,
  ADD COLUMN "ttn_wait_hours" INTEGER NOT NULL DEFAULT 72;

-- Ссылка на PDF ТТН для способа доставки (вместо одной ссылки в .env)
ALTER TABLE "delivery_methods" ADD COLUMN "ttn_pdf_url" TEXT;

-- Вид шаблона: оформление заказа, мониторинг статуса, ожидание ТТН
CREATE TYPE "template_kind" AS ENUM ('ORDER', 'STATUS', 'TTN');
ALTER TABLE "suppliers_templates" ADD COLUMN "kind" "template_kind" NOT NULL DEFAULT 'ORDER';
CREATE INDEX "suppliers_templates_supplier_kind_active_idx" ON "suppliers_templates"("supplier_id", "kind", "applies_to", "is_active");

-- Задание: закреплённый вариант комментария, статус у поставщика, проверки исполнителем
ALTER TABLE "orders"
  ADD COLUMN "comment_variant" INTEGER,
  ADD COLUMN "supplier_status" TEXT,
  ADD COLUMN "supplier_status_at" TIMESTAMP(3),
  ADD COLUMN "supplier_canceled_at" TIMESTAMP(3),
  ADD COLUMN "status_monitor_done" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "next_status_check_at" TIMESTAMP(3),
  ADD COLUMN "next_ttn_check_at" TIMESTAMP(3),
  ADD COLUMN "check_kind" "template_kind",
  ADD COLUMN "check_token" TEXT,
  ADD COLUMN "check_locked_at" TIMESTAMP(3),
  ADD COLUMN "check_locked_by" TEXT;
CREATE INDEX "orders_check_idx" ON "orders"("task_status", "next_status_check_at", "next_ttn_check_at");

-- Статусы заказа на сайте поставщика и их сопоставление с нашими
CREATE TABLE "supplier_statuses" (
  "id" SERIAL NOT NULL,
  "supplier_id" INTEGER NOT NULL,
  "name" TEXT NOT NULL,
  "key" TEXT NOT NULL,
  "crm_status_id" INTEGER,
  "is_cancel" BOOLEAN NOT NULL DEFAULT false,
  "is_final" BOOLEAN NOT NULL DEFAULT false,
  "seen_count" INTEGER NOT NULL DEFAULT 0,
  "last_seen_at" TIMESTAMP(3),
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "supplier_statuses_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "supplier_statuses_supplier_id_fkey" FOREIGN KEY ("supplier_id") REFERENCES "supplies"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "supplier_statuses_supplier_id_key_key" ON "supplier_statuses"("supplier_id", "key");
