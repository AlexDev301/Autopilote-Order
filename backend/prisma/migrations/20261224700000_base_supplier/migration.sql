-- Поставщик товара - из базы товаров (supplier_id), а не из поля CRM «Постачальник»
-- Сопоставление: ID поставщика в базе товаров
ALTER TABLE "supplies" ADD COLUMN "lookup_supplier_id" INTEGER;
CREATE UNIQUE INDEX "supplies_lookup_supplier_id_key" ON "supplies" ("lookup_supplier_id");
-- supplier_id товара из базы (как пришёл, до сопоставления)
ALTER TABLE "order_items" ADD COLUMN "base_supplier_id" INTEGER;
