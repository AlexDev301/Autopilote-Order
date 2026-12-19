-- ===== supplies: сопоставление с CRM + флаг «нужен файл ТТН» =====
ALTER TABLE "supplies"
  ADD COLUMN "crm_id" INTEGER,
  ADD COLUMN "crm_label" TEXT,
  ADD COLUMN "code" TEXT,
  ADD COLUMN "requires_ttn_file" BOOLEAN NOT NULL DEFAULT false;
CREATE UNIQUE INDEX "supplies_crm_id_key" ON "supplies"("crm_id");

-- ===== products: поставщик товара =====
ALTER TABLE "products" ADD COLUMN "supplier_id" INTEGER;
CREATE INDEX "products_supplier_id_idx" ON "products"("supplier_id");
ALTER TABLE "products" ADD CONSTRAINT "products_supplier_id_fkey" FOREIGN KEY ("supplier_id") REFERENCES "supplies"("id") ON DELETE SET NULL ON UPDATE CASCADE;
