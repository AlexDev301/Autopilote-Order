-- Повтор после временной ошибки исполнителя - не раньше этого времени (без паузы задание сразу выдавалось снова)
ALTER TABLE "orders" ADD COLUMN "retry_at" TIMESTAMP(3);
-- Исполнитель прервал задание вручную: в FAILED, без автоповтора
ALTER TYPE "fail_reason" ADD VALUE IF NOT EXISTS 'ABORTED';
