BEGIN;
CREATE TABLE "marketplace_groups" (
  "id" SERIAL PRIMARY KEY,
  "name" TEXT NOT NULL,
  "name_key" TEXT NOT NULL
);
CREATE UNIQUE INDEX "marketplace_groups_name_key_key" ON "marketplace_groups" ("name_key");
ALTER TABLE "marketplace_accounts"
  ADD COLUMN "group_id" INTEGER REFERENCES "marketplace_groups" ("id") ON DELETE SET NULL ON UPDATE CASCADE;
CREATE INDEX "marketplace_accounts_group_id_idx" ON "marketplace_accounts" ("group_id");
COMMIT;
