-- Справочник отделений Новой почты целиком: загружается по таймеру (NOVAPOSHTA_SYNC_INTERVAL_HOURS), шаблон берёт
-- название отделения из базы, а не из API НП
ALTER TABLE "np_warehouses"
  ADD COLUMN "city_name" TEXT,
  ADD COLUMN "category" TEXT,
  ADD COLUMN "synced_at" TIMESTAMP(3);
CREATE INDEX "np_warehouses_city_ref_idx" ON "np_warehouses" ("city_ref");

-- Состояние загрузки справочника (одна строка, id = 'novaposhta')
CREATE TABLE "np_sync_state" (
  "id" TEXT NOT NULL,
  "is_running" BOOLEAN NOT NULL DEFAULT false,
  "started_at" TIMESTAMP(3),
  "last_success_at" TIMESTAMP(3),
  "last_error" TEXT,
  "last_error_at" TIMESTAMP(3),
  "total" INTEGER NOT NULL DEFAULT 0,
  "removed" INTEGER NOT NULL DEFAULT 0,
  CONSTRAINT "np_sync_state_pkey" PRIMARY KEY ("id")
);
