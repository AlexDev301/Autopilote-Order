-- Адресная доставка: вид (отделение / адрес / почтомат) и части адреса из SalesDrive (streetName, house, flat).
-- Улица, дом и квартира - ПДн, хранятся зашифрованными (AES-256-GCM), как delivery_address.
ALTER TABLE "orders"
  ADD COLUMN "delivery_kind" TEXT,
  ADD COLUMN "delivery_street" TEXT,
  ADD COLUMN "delivery_house" TEXT,
  ADD COLUMN "delivery_flat" TEXT;
