-- Всплывающее окно: сколько ждать его появления после открытия страницы (окна, которые всплывают через несколько секунд)
ALTER TABLE "suppliers_popups"
  -- 0 - проверить один раз сразу (как раньше)
  ADD COLUMN "appear_timeout_ms" INTEGER NOT NULL DEFAULT 0;
