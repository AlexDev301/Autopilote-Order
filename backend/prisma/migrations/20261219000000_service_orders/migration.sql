-- Сервисные заявки: по расписанию создать заявку в CRM с указанным статусом и товарами (по артикулу)
CREATE TABLE "service_order_tasks" (
  "id"            SERIAL PRIMARY KEY,
  "name"          TEXT NOT NULL,
  "enabled"       BOOLEAN NOT NULL DEFAULT true,
  -- ID статуса заявки в SalesDrive
  "status_id"     INTEGER NOT NULL,
  -- Товары: [{"sku": "AB-1", "quantity": 2, "price": 100}] (price необязательна)
  "items"         JSONB NOT NULL,
  -- ONCE - один раз в run_at; DAILY - каждый день (или в дни недели weekdays) в time
  "schedule_type" TEXT NOT NULL,
  "run_at"        TIMESTAMP(3),
  -- Время дня "HH:mm" (часовой пояс SALESDRIVE_TIMEZONE)
  "time"          TEXT,
  -- Дни недели 1-7 (пн-вс); пусто - каждый день
  "weekdays"      INTEGER[] NOT NULL DEFAULT '{}',
  "next_run_at"   TIMESTAMP(3),
  "last_run_at"   TIMESTAMP(3),
  "last_ok"       BOOLEAN,
  "last_error"    TEXT,
  "last_crm_id"   TEXT,
  "runs_count"    INTEGER NOT NULL DEFAULT 0,
  "created_by_id" INTEGER,
  "created_at"    TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at"    TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX "service_order_tasks_due_idx" ON "service_order_tasks"("enabled", "next_run_at");

-- Журнал запусков
CREATE TABLE "service_order_runs" (
  "id"           SERIAL PRIMARY KEY,
  "task_id"      INTEGER NOT NULL REFERENCES "service_order_tasks"("id") ON DELETE CASCADE,
  "created_at"   TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  -- Запуск вручную из панели (не по расписанию)
  "manual"       BOOLEAN NOT NULL DEFAULT false,
  "ok"           BOOLEAN NOT NULL,
  "crm_order_id" TEXT,
  "error"        TEXT,
  -- Что ушло в CRM: товары после поиска по артикулу
  "items"        JSONB
);
CREATE INDEX "service_order_runs_task_idx" ON "service_order_runs"("task_id", "created_at");
