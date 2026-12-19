import { z } from 'zod';

/**
 * Номер ТТН: проверка формата до записи из любого канала (исполнитель, мониторинг, API поставщика, панель).
 * Без неё текст со страницы поставщика («Не готова», «Очікує») закрыл бы задание и ушёл в CRM как номер.
 *
 * Нормализация: пробелы (в т.ч. неразрывные) и дефисы убираются, буквы - заглавные («20 4500 0000 1234» -> «20450000001234»).
 * Годится: только латиница и цифры, 8-30 символов, из них не меньше 8 цифр. Это покрывает Новую почту (14 цифр),
 * Укрпошту (13 цифр или RR123456789UA), Meest и Rozetka Delivery.
 * TODO(review): формат общий для всех перевозчиков; строгие правила по перевозчику - если понадобятся.
 */
export function normalizeTtn(raw: string | null | undefined): string | null {
  const v = (raw ?? '').replace(/[\s\u00a0\u2009\u202f-]+/g, '').toUpperCase();
  if (!/^[A-Z0-9]{8,30}$/.test(v)) return null;
  if ((v.match(/\d/g) ?? []).length < 8) return null;
  return v;
}

export const TTN_FORMAT_ERROR = 'Не похоже на номер ТТН: нужны латиница и цифры (не меньше 8 цифр), например 20450000001234';

/** Поле схемы: номер ТТН (нормализованный); неверный формат - 400 */
export const ttnNumberField = z
  .string()
  .trim()
  .max(64)
  .transform((v, ctx) => {
    const n = normalizeTtn(v);
    if (!n) {
      ctx.addIssue({ code: 'custom', message: `${TTN_FORMAT_ERROR}. Получено: «${v.slice(0, 40)}»` });
      return z.NEVER;
    }
    return n;
  });
