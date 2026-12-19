-- Комментарий для поставщика из колонки заявки CRM (SALESDRIVE_FIELD_SUPPLIER_COMMENT), зашифрован.
-- Заполнен - уходит поставщику вместо варианта по кругу и комментария шаблона.
ALTER TABLE "orders" ADD COLUMN "supplier_comment" TEXT;
