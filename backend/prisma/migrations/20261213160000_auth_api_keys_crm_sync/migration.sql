-- CreateEnum
CREATE TYPE "user_role" AS ENUM ('ADMIN', 'OPERATOR');

-- CreateEnum
CREATE TYPE "task_status" AS ENUM ('NEW', 'PROCESSING', 'WAITING_TTN', 'TTN_RECEIVED', 'COMPLETED', 'FAILED', 'CANCELED');

-- ===== users =====
ALTER TABLE "users"
  ADD COLUMN "role" "user_role" NOT NULL DEFAULT 'OPERATOR',
  ADD COLUMN "two_factor_enabled" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "two_factor_secret" TEXT,
  ADD COLUMN "last_login_at" TIMESTAMP(3);

CREATE UNIQUE INDEX "users_email_key" ON "users"("email");
CREATE UNIQUE INDEX "users_username_key" ON "users"("username");

-- ===== auth_log =====
CREATE INDEX "auth_log_ip_createdAt_idx" ON "auth_log"("ip", "createdAt");

-- ===== refresh_tokens =====
CREATE TABLE "refresh_tokens" (
    "id" SERIAL NOT NULL,
    "user_id" INTEGER NOT NULL,
    "token_hash" TEXT NOT NULL,
    "family_id" TEXT NOT NULL,
    "expires_at" TIMESTAMP(3) NOT NULL,
    "revoked_at" TIMESTAMP(3),
    "replaced_by" INTEGER,
    "ip" TEXT,
    "user_agent" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "refresh_tokens_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "refresh_tokens_token_hash_key" ON "refresh_tokens"("token_hash");
CREATE INDEX "refresh_tokens_user_id_idx" ON "refresh_tokens"("user_id");
CREATE INDEX "refresh_tokens_family_id_idx" ON "refresh_tokens"("family_id");
ALTER TABLE "refresh_tokens" ADD CONSTRAINT "refresh_tokens_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- ===== api_keys =====
CREATE TABLE "api_keys" (
    "id" SERIAL NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "prefix" TEXT NOT NULL,
    "key_hash" TEXT NOT NULL,
    "scopes" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "allowed_ips" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "rate_limit_per_minute" INTEGER,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "expires_at" TIMESTAMP(3),
    "last_used_at" TIMESTAMP(3),
    "last_used_ip" TEXT,
    "revoked_at" TIMESTAMP(3),
    "created_by_id" INTEGER,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "api_keys_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "api_keys_prefix_key" ON "api_keys"("prefix");
CREATE UNIQUE INDEX "api_keys_key_hash_key" ON "api_keys"("key_hash");
ALTER TABLE "api_keys" ADD CONSTRAINT "api_keys_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- ===== crm sync =====
CREATE TABLE "crm_sync_state" (
    "id" TEXT NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "interval_sec" INTEGER NOT NULL DEFAULT 120,
    "cursor" TIMESTAMP(3),
    "is_running" BOOLEAN NOT NULL DEFAULT false,
    "last_run_at" TIMESTAMP(3),
    "last_success_at" TIMESTAMP(3),
    "last_error" TEXT,
    "last_fetched" INTEGER NOT NULL DEFAULT 0,
    "last_created" INTEGER NOT NULL DEFAULT 0,
    "last_updated" INTEGER NOT NULL DEFAULT 0,
    "extra_filters" JSONB,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "crm_sync_state_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "crm_request_log" (
    "id" SERIAL NOT NULL,
    "provider" TEXT NOT NULL,
    "endpoint" TEXT NOT NULL,
    "status_code" INTEGER,
    "duration_ms" INTEGER,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "crm_request_log_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "crm_request_log_provider_created_at_idx" ON "crm_request_log"("provider", "created_at");

-- ===== customers: phone Int -> Text (380XXXXXXXXX не помещается в INTEGER) =====
ALTER TABLE "customers" ALTER COLUMN "phone" DROP NOT NULL;
ALTER TABLE "customers" ALTER COLUMN "phone" SET DATA TYPE TEXT USING "phone"::TEXT;
CREATE UNIQUE INDEX "customers_phone_key" ON "customers"("phone");

-- ===== products =====
ALTER TABLE "products" ADD COLUMN "crm_id" TEXT;
CREATE UNIQUE INDEX "products_crm_id_key" ON "products"("crm_id");

-- ===== supplies =====
ALTER TABLE "supplies" ADD COLUMN "name" TEXT;

-- ===== orders (задания) =====
ALTER TABLE "orders" ALTER COLUMN "payment_method_id" DROP NOT NULL;
ALTER TABLE "orders" ALTER COLUMN "delivery_company_id" DROP NOT NULL;
ALTER TABLE "orders"
  ADD COLUMN "task_status" "task_status" NOT NULL DEFAULT 'NEW',
  ADD COLUMN "attempts" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "error_message" TEXT,
  ADD COLUMN "locked_by" TEXT,
  ADD COLUMN "locked_at" TIMESTAMP(3),
  ADD COLUMN "placed_at" TIMESTAMP(3),
  ADD COLUMN "ttn_deadline" TIMESTAMP(3),
  ADD COLUMN "ttn_file_url" TEXT,
  ADD COLUMN "crm_status_id" INTEGER,
  ADD COLUMN "auto_order" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "setup_transport_number" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "recipient_name" TEXT,
  ADD COLUMN "recipient_phone" TEXT,
  ADD COLUMN "delivery_city" TEXT,
  ADD COLUMN "delivery_address" TEXT,
  ADD COLUMN "delivery_branch" TEXT,
  ADD COLUMN "delivery_provider" TEXT,
  ADD COLUMN "payment_amount" DECIMAL(12,2),
  ADD COLUMN "prepayment_amount" DECIMAL(12,2),
  ADD COLUMN "comment" TEXT,
  ADD COLUMN "crm_order_time" TIMESTAMP(3),
  ADD COLUMN "crm_updated_at" TIMESTAMP(3),
  ADD COLUMN "crm_payload" JSONB,
  ADD COLUMN "synced_at" TIMESTAMP(3),
  ADD COLUMN "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  ADD COLUMN "supplier_id" INTEGER;

CREATE UNIQUE INDEX "orders_original_id_key" ON "orders"("original_id");
CREATE INDEX "orders_task_status_auto_order_idx" ON "orders"("task_status", "auto_order");
CREATE INDEX "orders_supplier_id_idx" ON "orders"("supplier_id");
ALTER TABLE "orders" ADD CONSTRAINT "orders_supplier_id_fkey" FOREIGN KEY ("supplier_id") REFERENCES "supplies"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- ===== order_items =====
DROP INDEX "order_items_order_id_product_id_key";
ALTER TABLE "order_items"
  ADD COLUMN "name" TEXT,
  ADD COLUMN "sku" TEXT,
  ADD COLUMN "variant" TEXT,
  ADD COLUMN "skip_ttn" BOOLEAN NOT NULL DEFAULT false;
CREATE INDEX "order_items_order_id_idx" ON "order_items"("order_id");

-- ===== tickets =====
ALTER TABLE "tickets"
  ADD COLUMN "dedupe_key" TEXT,
  ADD COLUMN "order_id" INTEGER;
CREATE INDEX "tickets_dedupe_key_status_idx" ON "tickets"("dedupe_key", "status");
ALTER TABLE "tickets" ADD CONSTRAINT "tickets_order_id_fkey" FOREIGN KEY ("order_id") REFERENCES "orders"("id") ON DELETE SET NULL ON UPDATE CASCADE;
