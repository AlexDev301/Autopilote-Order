-- Ссылки не http(s) (javascript:, data:, file: и т.п.) из данных до введения валидации httpUrl.
-- Шаблоны с плейсхолдерами (suppliers_templates.search_url_template, suppliers_forms.url_pattern)
-- валидацией httpUrl не проверяются — их не трогаем.

UPDATE "orders" SET "ttn_file_url" = NULL
 WHERE "ttn_file_url" IS NOT NULL AND "ttn_file_url" !~* '^https?://';

UPDATE "supplies" SET "site_url" = NULL
 WHERE "site_url" IS NOT NULL AND "site_url" !~* '^https?://';

UPDATE "supplies" SET "login_url" = NULL
 WHERE "login_url" IS NOT NULL AND "login_url" !~* '^https?://';

UPDATE "suppliers_templates" SET "search_start_url" = NULL
 WHERE "search_start_url" IS NOT NULL AND "search_start_url" !~* '^https?://';

-- TODO(review): у скриншотов тикетов "url" NOT NULL, поэтому вместо NULL ставим 'about:blank' и не удаляем строку:
-- запись (имя файла, привязка к тикету) остаётся для истории, а опасная ссылка исчезает.
-- Файлы из S3 (storageKey задан, url = s3://…) не трогаем.
UPDATE "TicketScreenshot" SET "url" = 'about:blank'
 WHERE "storageKey" IS NULL AND "url" !~* '^https?://';
