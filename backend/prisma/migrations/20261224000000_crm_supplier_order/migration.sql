-- Номер заказа у поставщика, уже записанный в CRM (SALESDRIVE_FIELD_SUPPLIER_ORDER): пишем, только если он изменился
ALTER TABLE "orders" ADD COLUMN "crm_supplier_order_id" TEXT;
