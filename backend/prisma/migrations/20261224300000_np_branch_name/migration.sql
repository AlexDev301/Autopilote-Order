-- Отделение Новой почты: коды из SalesDrive (cityRef, branchRef). Название отделения («Пункт приймання-видачі
-- (до 30 кг): вул. Центральна, 34а ...») берётся по branchRef из справочника НП - по нему шаблон выбирает отделение
ALTER TABLE "orders"
  ADD COLUMN "delivery_city_ref" TEXT,
  ADD COLUMN "delivery_branch_ref" TEXT;

-- Справочник отделений НП, уже полученных из API (чтобы не спрашивать НП повторно)
CREATE TABLE "np_warehouses" (
  "ref" TEXT NOT NULL,
  "number" TEXT,
  "city_ref" TEXT,
  "description" TEXT NOT NULL,
  "fetched_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "np_warehouses_pkey" PRIMARY KEY ("ref")
);
