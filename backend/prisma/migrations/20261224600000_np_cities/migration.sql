-- Справочник населённых пунктов Новой почты (getCities): по коду города из заявки (cityRef) - строка, как в списках
-- городов на сайтах: «Київ (місто) Київська область» = description + (type_description) + area_description + область
CREATE TABLE "np_cities" (
  "ref" TEXT NOT NULL,
  "description" TEXT NOT NULL,
  "type_description" TEXT,
  "area_description" TEXT,
  "fetched_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "synced_at" TIMESTAMP(3),
  CONSTRAINT "np_cities_pkey" PRIMARY KEY ("ref")
);
ALTER TABLE "np_sync_state" ADD COLUMN "cities_total" INTEGER NOT NULL DEFAULT 0;
