import { env } from '@/config/env';
import bcrypt from 'bcryptjs';

// bcrypt - одностороннее хэширование: для паролей, API-ключей, refresh-токенов.
// Для данных, которые нужно читать обратно (ПДн, доступы поставщиков), - AES в crypto.ts.

export function hashPassword(password: string) {
  return bcrypt.hash(password, env.BCRYPT_ROUNDS);
}

/** Для случайных секретов высокой энтропии (ключи, токены) хватает меньшей стоимости */
export function hashSecret(secret: string) {
  return bcrypt.hash(secret, env.BCRYPT_TOKEN_ROUNDS);
}

export function verifyHash(value: string, hash: string) {
  return bcrypt.compare(value, hash);
}

export function isBcryptHash(hash: string) {
  return /^\$2[aby]\$\d{2}\$/.test(hash);
}
