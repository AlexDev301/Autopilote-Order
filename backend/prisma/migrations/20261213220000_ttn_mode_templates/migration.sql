-- ===== Режим ТТН поставщика =====
CREATE TYPE "ttn_mode" AS ENUM ('SUPPLIER_TTN', 'OWN_TTN');

ALTER TABLE "supplies"
  ADD COLUMN "ttn_mode" "ttn_mode" NOT NULL DEFAULT 'SUPPLIER_TTN',
  ADD COLUMN "ttn_file_required" BOOLEAN NOT NULL DEFAULT false;
-- Прежний флаг «нужен файл ТТН» = отправка по нашей ТТН с файлом
UPDATE "supplies" SET "ttn_mode" = 'OWN_TTN', "ttn_file_required" = true WHERE "requires_ttn_file" = true;
ALTER TABLE "supplies" DROP COLUMN "requires_ttn_file";

ALTER TABLE "orders"
  ADD COLUMN "ttn_mode" "ttn_mode",
  ADD COLUMN "ttn_file_required" BOOLEAN NOT NULL DEFAULT false;
UPDATE "orders" o SET "ttn_mode" = s."ttn_mode", "ttn_file_required" = s."ttn_file_required"
  FROM "supplies" s WHERE o."supplier_id" = s."id";

-- ===== Конструктор шаблонов =====
-- В схеме Prisma поле name было, а в исходных миграциях столбцов не создавали — добавляем (если их ещё нет)
ALTER TABLE "suppliers_templates" ADD COLUMN IF NOT EXISTS "name" TEXT NOT NULL DEFAULT '';
ALTER TABLE "suppliers_templates" ALTER COLUMN "name" DROP DEFAULT;
ALTER TABLE "suppliers_forms" ADD COLUMN IF NOT EXISTS "name" TEXT NOT NULL DEFAULT '';
ALTER TABLE "suppliers_forms" ALTER COLUMN "name" DROP DEFAULT;
ALTER TABLE "suppliers_forms_selectors" ADD COLUMN IF NOT EXISTS "name" TEXT NOT NULL DEFAULT '';
ALTER TABLE "suppliers_forms_selectors" ALTER COLUMN "name" DROP DEFAULT;

CREATE TYPE "supplier_page_type" AS ENUM ('LOGIN', 'SEARCH', 'PRODUCT', 'CART', 'CHECKOUT', 'SUCCESS', 'TTN', 'OTHER');
CREATE TYPE "selector_action" AS ENUM ('FILL', 'SELECT', 'CLICK', 'UPLOAD', 'CHECK', 'WAIT_FOR', 'READ');
CREATE TYPE "selector_type" AS ENUM ('CSS', 'XPATH');
CREATE TYPE "template_condition" AS ENUM ('ALWAYS', 'OWN_TTN', 'OWN_TTN_FILE', 'SUPPLIER_TTN');

ALTER TABLE "suppliers_templates"
  ADD COLUMN "version" INTEGER NOT NULL DEFAULT 1,
  ADD COLUMN "is_active" BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN "comment_template" TEXT,
  ADD COLUMN "created_by_id" INTEGER,
  ADD COLUMN "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;
CREATE INDEX "suppliers_templates_supplier_id_is_active_idx" ON "suppliers_templates"("supplier_id", "is_active");

ALTER TABLE "suppliers_forms"
  ADD COLUMN "page_type" "supplier_page_type" NOT NULL DEFAULT 'OTHER',
  ADD COLUMN "url_pattern" TEXT,
  ADD COLUMN "condition" "template_condition" NOT NULL DEFAULT 'ALWAYS',
  ADD COLUMN "sort_order" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "description" TEXT;

ALTER TABLE "suppliers_forms_selectors"
  ADD COLUMN "field_key" TEXT,
  ADD COLUMN "action" "selector_action" NOT NULL DEFAULT 'FILL',
  ADD COLUMN "selector_type" "selector_type" NOT NULL DEFAULT 'CSS',
  ADD COLUMN "selector" TEXT NOT NULL DEFAULT '',
  ADD COLUMN "value_source" TEXT,
  ADD COLUMN "value" TEXT,
  ADD COLUMN "options" JSONB,
  ADD COLUMN "condition" "template_condition" NOT NULL DEFAULT 'ALWAYS',
  ADD COLUMN "required" BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN "sort_order" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "wait_after_ms" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "timeout_ms" INTEGER NOT NULL DEFAULT 10000,
  ADD COLUMN "description" TEXT;
