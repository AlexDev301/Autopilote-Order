-- Статус поставщика: code - значение, как его отдаёт API или сайт (по нему сопоставление, key = нормализованный code);
-- name - название для людей, его можно переименовать (например, по-русски), сопоставление от этого не меняется.
ALTER TABLE "supplier_statuses" ADD COLUMN "code" TEXT;
UPDATE "supplier_statuses" SET "code" = "name";
ALTER TABLE "supplier_statuses" ALTER COLUMN "code" SET NOT NULL;

-- Ключ статуса у задания (supplier_status остаётся названием для показа)
ALTER TABLE "orders" ADD COLUMN "supplier_status_code" TEXT;
UPDATE "orders"
   SET "supplier_status_code" = lower(regexp_replace(regexp_replace(btrim("supplier_status"), '\s+', ' ', 'g'), '[.!:;,]+$', ''))
 WHERE "supplier_status" IS NOT NULL;

-- Opt-Drop: статусы, уже созданные по названиям из API, переводим на коды API (название остаётся прежним)
CREATE TEMP TABLE "_od_status_map" ("label" TEXT, "code" TEXT);
INSERT INTO "_od_status_map" VALUES
  ('очікує підтвердження', 'waiting_confirmation'),
  ('новий', 'new'),
  ('прийнятий', 'accepted'),
  ('прийнятий · прийнято в роботу', 'accepted:f8'),
  ('прийнятий · у процесі зборки', 'accepted:print'),
  ('прийнятий · упаковано', 'accepted:data_scan'),
  ('прийнятий · передано на пошту', 'accepted:data_gave'),
  ('відправлений', 'sent'),
  ('завершений', 'completed'),
  ('повернений', 'returned'),
  ('скасований', 'canceled');

UPDATE "supplier_statuses" s
   SET "code" = m."code", "key" = m."code"
  FROM "_od_status_map" m, "supplies" p
 WHERE p."id" = s."supplier_id" AND p."api_provider" = 'opt-drop' AND s."key" = m."label"
   AND NOT EXISTS (SELECT 1 FROM "supplier_statuses" x WHERE x."supplier_id" = s."supplier_id" AND x."key" = m."code");

UPDATE "orders" o
   SET "supplier_status_code" = m."code"
  FROM "_od_status_map" m, "supplies" p
 WHERE p."id" = o."supplier_id" AND p."api_provider" = 'opt-drop' AND o."supplier_status_code" = m."label";

DROP TABLE "_od_status_map";
