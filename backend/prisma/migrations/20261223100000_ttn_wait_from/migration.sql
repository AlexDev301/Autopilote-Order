-- С какого момента снова ждём ТТН («Снова ждать ТТН» после истечения срока); null - с момента оформления (placed_at)
ALTER TABLE "orders" ADD COLUMN "ttn_wait_from" TIMESTAMP(3);
