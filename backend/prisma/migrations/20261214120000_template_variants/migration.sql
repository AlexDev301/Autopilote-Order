-- Несколько шаблонов на поставщика: отдельный сценарий оформления под каждый вариант отправки.
-- applies_to: ALWAYS — универсальный (как раньше), OWN_TTN — по нашей ТТН, OWN_TTN_FILE — по нашей ТТН с PDF,
-- SUPPLIER_TTN — ТТН создаёт поставщик. Версии и активная версия ведутся отдельно по каждому варианту.
-- Существующие шаблоны становятся универсальными — поведение не меняется.
ALTER TABLE "suppliers_templates" ADD COLUMN "applies_to" "template_condition" NOT NULL DEFAULT 'ALWAYS';

DROP INDEX IF EXISTS "suppliers_templates_supplier_id_is_active_idx";
CREATE INDEX "suppliers_templates_supplier_id_applies_to_is_active_idx" ON "suppliers_templates"("supplier_id", "applies_to", "is_active");
