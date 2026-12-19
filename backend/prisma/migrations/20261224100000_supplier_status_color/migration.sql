-- Цвет статуса поставщика в панели (null - авто: отмена красный, конечный зелёный, остальные синий)
ALTER TABLE "supplier_statuses" ADD COLUMN "color" TEXT;
