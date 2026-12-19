-- Поставщик может принимать оба варианта отправки (по нашей ТТН и по ТТН поставщика).
-- У поставщика — свой тип с BOTH; у задания остаётся ttn_mode (всегда один вариант).
CREATE TYPE "supplier_ttn_mode" AS ENUM ('SUPPLIER_TTN', 'OWN_TTN', 'BOTH');

ALTER TABLE "supplies" ALTER COLUMN "ttn_mode" DROP DEFAULT;
ALTER TABLE "supplies" ALTER COLUMN "ttn_mode" TYPE "supplier_ttn_mode" USING ("ttn_mode"::text::"supplier_ttn_mode");
ALTER TABLE "supplies" ALTER COLUMN "ttn_mode" SET DEFAULT 'SUPPLIER_TTN';

-- Выбор варианта в заявке CRM (поле supplierTTN): true — ТТН создаёт поставщик
ALTER TABLE "orders" ADD COLUMN "crm_supplier_ttn" BOOLEAN NOT NULL DEFAULT false;
