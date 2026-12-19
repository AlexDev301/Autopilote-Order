-- Неизвестно, оформлен ли заказ у поставщика (исполнитель пропал посреди оформления или нажал «Оформить» без ясного результата).
-- Вернуть такое задание в очередь можно только после подтверждения оператора, что заказа у поставщика нет.
ALTER TABLE "orders" ADD COLUMN "placement_uncertain" BOOLEAN NOT NULL DEFAULT false;

-- Уже упавшие по «исполнитель не ответил» задания без номера у поставщика - тоже под защитой
UPDATE "orders" SET "placement_uncertain" = true
 WHERE "task_status" = 'FAILED' AND "fail_reason" = 'NO_RESPONSE' AND "placed_at" IS NULL AND "supplier_order_id" IS NULL;

-- Справочник Новой почты: удалённые населённые пункты считаются отдельно от отделений
ALTER TABLE "np_sync_state" ADD COLUMN "cities_removed" INTEGER NOT NULL DEFAULT 0;
