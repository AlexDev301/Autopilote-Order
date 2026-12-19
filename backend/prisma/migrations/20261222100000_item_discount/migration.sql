-- Скидка по позиции заявки CRM и сумма позиции со скидкой (колонка «Сумма со скидкой» в SalesDrive).
-- discount - на сколько уменьшена сумма позиции (отрицательная - наценка); line_total = цена × количество − discount
ALTER TABLE "order_items"
  ADD COLUMN "discount" DECIMAL(12,2),
  ADD COLUMN "line_total" DECIMAL(12,2);
