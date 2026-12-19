-- Почтовый индекс (Укрпочта и др.) из ord_delivery_data SalesDrive
ALTER TABLE "orders" ADD COLUMN "delivery_post_index" TEXT;
