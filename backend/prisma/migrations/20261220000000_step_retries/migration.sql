-- Шаг шаблона: пауза перед шагом и несколько попыток (нажать, ввести...) с паузой между ними
ALTER TABLE "suppliers_forms_selectors"
  -- Пауза перед шагом, мс (дать странице «успокоиться»: анимация, подгрузка)
  ADD COLUMN "wait_before_ms" INTEGER NOT NULL DEFAULT 0,
  -- Сколько раз пробовать выполнить шаг (1 - без повторов)
  ADD COLUMN "attempts"       INTEGER NOT NULL DEFAULT 1,
  -- Пауза между попытками, мс
  ADD COLUMN "retry_delay_ms" INTEGER NOT NULL DEFAULT 1000;
