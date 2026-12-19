-- Скриншоты заданий: к какому заданию и шагу относится файл (счётчик в списке заданий, ротация по статусам)
ALTER TABLE "files"
  -- Задание, к которому BAS загрузил скриншот (при удалении задания файл остаётся без привязки)
  ADD COLUMN "order_id"  INTEGER REFERENCES "orders"("id") ON DELETE SET NULL,
  -- Шаг шаблона «Страница → шаг», на котором сделан скриншот
  ADD COLUMN "step_name" TEXT,
  -- Когда снят: BEFORE / AFTER (по настройке шага), ERROR (при ошибке), OTHER
  ADD COLUMN "phase"     TEXT;
CREATE INDEX "files_order_id_idx" ON "files"("order_id");

-- Баланс в кабинете поставщика (включается для каждого поставщика отдельно)
ALTER TABLE "supplies"
  ADD COLUMN "track_balance" BOOLEAN NOT NULL DEFAULT false,
  -- Последний известный баланс и когда BAS его прочитал
  ADD COLUMN "balance"       DECIMAL(14,2),
  ADD COLUMN "balance_at"    TIMESTAMP(3);

ALTER TABLE "orders"
  -- Сколько списано с баланса у поставщика за этот заказ и какой баланс остался после
  ADD COLUMN "supplier_charged" DECIMAL(12,2),
  ADD COLUMN "supplier_balance" DECIMAL(14,2);
