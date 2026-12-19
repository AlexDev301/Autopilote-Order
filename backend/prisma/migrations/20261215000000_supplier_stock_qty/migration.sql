-- Наличие товара у поставщика по базе товаров (поле PRODUCT_LOOKUP_SUPPLIER_FIELD, по умолчанию quantity).
-- Только для информации оператору: на решение (AWAITING_DECISION) влияет лишь остаток нашего склада.
ALTER TABLE "order_items" ADD COLUMN "supplier_stock_qty" INTEGER;
