-- Этап 3: ручной поставщик не перетирается синхронизацией; проблемы с данными заявки
ALTER TABLE "orders"
  ADD COLUMN "supplier_manual" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "data_issue" TEXT;
