-- API поставщика для мониторинга статуса и ТТН (вместо шаблонов «Статус» и «ТТН»)
ALTER TABLE "supplies"
  ADD COLUMN "api_provider" TEXT,
  ADD COLUMN "api_token" TEXT,
  ADD COLUMN "api_monitor" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "api_last_ok_at" TIMESTAMP(3),
  ADD COLUMN "api_last_error" TEXT,
  ADD COLUMN "api_last_error_at" TIMESTAMP(3);
