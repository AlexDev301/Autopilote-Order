-- Н7: не более одного открытого тикета на ключ дедупликации (два параллельных события не создадут дубль)

-- Если дубли уже есть — оставляем ключ у самого старого открытого тикета, у остальных убираем (тикеты не трогаем)
-- TODO(review): проверьте такие тикеты вручную: SELECT * FROM tickets WHERE dedupe_key IS NULL AND status <> 'CLOSE';
UPDATE "tickets" t
   SET "dedupe_key" = NULL
 WHERE t."dedupe_key" IS NOT NULL
   AND t."status" <> 'CLOSE'
   AND t."id" <> (
     SELECT MIN(t2."id") FROM "tickets" t2
      WHERE t2."dedupe_key" = t."dedupe_key" AND t2."status" <> 'CLOSE'
   );

-- TODO(review): частичный индекс не описывается в схеме Prisma — `prisma migrate diff` / `migrate dev`
-- покажут его как лишний. Не удаляйте его при генерации следующих миграций.
CREATE UNIQUE INDEX "tickets_dedupe_open" ON "tickets"("dedupe_key")
  WHERE "dedupe_key" IS NOT NULL AND "status" <> 'CLOSE';
