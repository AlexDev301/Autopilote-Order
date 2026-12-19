-- Всплывающие окна на сайте поставщика (часть версии шаблона)
CREATE TABLE "suppliers_popups" (
    "id" SERIAL NOT NULL,
    "template_id" INTEGER NOT NULL,
    "name" TEXT NOT NULL,
    "selector_type" "selector_type" NOT NULL DEFAULT 'CSS',
    "selector" TEXT NOT NULL,
    "close_selector" TEXT,
    "close_key" TEXT,
    "page_types" "supplier_page_type"[] DEFAULT ARRAY[]::"supplier_page_type"[],
    "wait_after_ms" INTEGER NOT NULL DEFAULT 300,
    "sort_order" INTEGER NOT NULL DEFAULT 0,
    "description" TEXT,

    CONSTRAINT "suppliers_popups_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "suppliers_popups_template_id_idx" ON "suppliers_popups"("template_id");

ALTER TABLE "suppliers_popups" ADD CONSTRAINT "suppliers_popups_template_id_fkey"
    FOREIGN KEY ("template_id") REFERENCES "suppliers_templates"("id") ON DELETE CASCADE ON UPDATE CASCADE;
