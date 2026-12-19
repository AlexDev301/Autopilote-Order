-- CreateEnum
CREATE TYPE "file_kind" AS ENUM ('TTN', 'SCREENSHOT', 'OTHER');

-- ===== refresh_tokens: bcrypt + selector =====
-- Старые refresh-токены (SHA-256) несовместимы с новым форматом — пользователям нужно войти заново.
DELETE FROM "refresh_tokens";
DROP INDEX "refresh_tokens_token_hash_key";
ALTER TABLE "refresh_tokens" ADD COLUMN "selector" TEXT NOT NULL;
CREATE UNIQUE INDEX "refresh_tokens_selector_key" ON "refresh_tokens"("selector");

-- ===== api_keys: bcrypt (уникальность хэша больше не нужна, поиск по prefix) =====
DROP INDEX "api_keys_key_hash_key";

-- ===== customers: шифрование ПДн + слепой индекс телефона =====
DROP INDEX "customers_phone_key";
ALTER TABLE "customers" ADD COLUMN "phone_hash" TEXT;
CREATE UNIQUE INDEX "customers_phone_hash_key" ON "customers"("phone_hash");

-- ===== orders =====
ALTER TABLE "orders" ALTER COLUMN "crm_payload" SET DATA TYPE TEXT USING "crm_payload"::TEXT;
ALTER TABLE "orders"
  ADD COLUMN "recipient_phone_hash" TEXT,
  ADD COLUMN "ttn_file_key" TEXT;
CREATE INDEX "orders_recipient_phone_hash_idx" ON "orders"("recipient_phone_hash");

-- ===== supplies: доступы к кабинету поставщика =====
ALTER TABLE "supplies"
  ADD COLUMN "site_url" TEXT,
  ADD COLUMN "login_url" TEXT,
  ADD COLUMN "auth_login" TEXT,
  ADD COLUMN "auth_password" TEXT,
  ADD COLUMN "cookies" TEXT,
  ADD COLUMN "cookies_updated_at" TIMESTAMP(3);

-- ===== TicketScreenshot =====
ALTER TABLE "TicketScreenshot"
  ADD COLUMN "storageKey" TEXT,
  ADD COLUMN "mimeType" TEXT,
  ADD COLUMN "size" INTEGER;

-- ===== files =====
CREATE TABLE "files" (
    "id" SERIAL NOT NULL,
    "key" TEXT NOT NULL,
    "bucket" TEXT NOT NULL,
    "kind" "file_kind" NOT NULL,
    "original_name" TEXT NOT NULL,
    "mime_type" TEXT NOT NULL,
    "size" INTEGER NOT NULL,
    "sha256" TEXT NOT NULL,
    "uploaded_by" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "files_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "files_key_key" ON "files"("key");
CREATE INDEX "files_kind_created_at_idx" ON "files"("kind", "created_at");
