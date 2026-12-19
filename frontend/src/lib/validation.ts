import { z } from 'zod';

/** Те же правила пароля, что на сервере (auth.schema.ts) - ошибка видна до отправки формы */
export const passwordSchema = z
  .string()
  .min(8, 'Минимум 8 символов')
  .max(128, 'Максимум 128 символов')
  .regex(/[A-Za-zА-Яа-я]/, 'Нужны буквы')
  .regex(/\d/, 'Нужны цифры');

export const otpCodeSchema = z.string().regex(/^\d{6}$/, '6 цифр из приложения');
