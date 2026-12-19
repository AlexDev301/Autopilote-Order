-- Этап 2: защита от повтора TOTP-кода
ALTER TABLE "users" ADD COLUMN "two_factor_last_counter" INTEGER;
