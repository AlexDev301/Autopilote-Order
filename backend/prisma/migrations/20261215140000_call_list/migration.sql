-- Обзвон покупателей: заказы, по которым нужно связаться с покупателем (нет товара, другая цена и т.п.).
-- Сервис помечает такие заказы сам, оператор ведёт статус звонка в панели («Аналитика» -> «Обзвон»).
ALTER TABLE "orders"
  -- Почему нужен звонок: OUT_OF_STOCK - BAS не нашёл товар у поставщика; NO_STOCK - по базе товаров нет ни у нас, ни у поставщика;
  -- PRICE_CHANGED - у поставщика другая цена; MANUAL - отметил оператор
  ADD COLUMN "call_reason"     TEXT,
  -- TO_CALL - нужно позвонить; NO_ANSWER - не дозвонились; WAIT - покупатель подождёт; INFORMED - сообщили, что товара нет;
  -- CANCELED - покупатель отказался; DONE - вопрос закрыт
  ADD COLUMN "call_status"     TEXT,
  ADD COLUMN "call_note"       TEXT,
  -- Когда заказ попал в обзвон (по этой дате фильтруется список)
  ADD COLUMN "call_marked_at"  TIMESTAMP(3),
  ADD COLUMN "call_updated_at" TIMESTAMP(3),
  ADD COLUMN "call_updated_by" TEXT;

CREATE INDEX "orders_call_idx" ON "orders"("call_status", "call_marked_at");
CREATE INDEX "orders_created_at_idx" ON "orders"("created_at");

-- Заказы, которые уже не оформились из-за отсутствия товара или цены, - сразу в обзвон
UPDATE "orders"
   SET "call_reason" = "fail_reason"::text, "call_status" = 'TO_CALL', "call_marked_at" = "updated_at"
 WHERE "task_status" = 'FAILED' AND "fail_reason" IN ('OUT_OF_STOCK', 'PRICE_CHANGED');
