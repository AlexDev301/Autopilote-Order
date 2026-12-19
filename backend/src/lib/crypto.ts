import { env } from '@/config/env';
import crypto from 'node:crypto';

const KEY = Buffer.from(env.ENCRYPTION_KEY, 'hex');

export function sha256(value: string): string {
  return crypto.createHash('sha256').update(value).digest('hex');
}

/** Криптостойкая случайная строка в base64url */
export function randomToken(bytes = 32): string {
  return crypto.randomBytes(bytes).toString('base64url');
}

/** Сравнение строк за постоянное время */
export function safeEqual(a: string, b: string): boolean {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  return ab.length === bb.length && crypto.timingSafeEqual(ab, bb);
}

/** AES-256-GCM. Формат: v1.<iv>.<tag>.<ciphertext> (base64url) */
export function encrypt(plain: string): string {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', KEY, iv);
  const data = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return ['v1', iv, tag, data].map(p => (typeof p === 'string' ? p : p.toString('base64url'))).join('.');
}

export function decrypt(payload: string): string {
  const [version, iv, tag, data] = payload.split('.');
  if (version !== 'v1' || !iv || !tag || !data) {
    throw new Error('Unsupported encrypted payload');
  }
  const decipher = crypto.createDecipheriv('aes-256-gcm', KEY, Buffer.from(iv, 'base64url'));
  decipher.setAuthTag(Buffer.from(tag, 'base64url'));
  return Buffer.concat([
    decipher.update(Buffer.from(data, 'base64url')),
    decipher.final()
  ]).toString('utf8');
}

const ENC_PREFIX = 'v1.';

export function isEncrypted(value: string): boolean {
  return value.startsWith(ENC_PREFIX);
}

/** Шифрует, пропуская null/undefined/пустые строки */
export function encryptOpt(value: string | null | undefined): string | null {
  if (value === null || value === undefined || value === '') return null;
  return encrypt(value);
}

/**
 * Расшифровка, терпимая к старым данным: значение без префикса v1.
 * (записано до включения шифрования) возвращается как есть.
 */
export function decryptOpt(value: string | null | undefined): string | null {
  if (value === null || value === undefined) return null;
  if (!isEncrypted(value)) return value;
  try {
    return decrypt(value);
  } catch (err) {
    console.error('[crypto] decrypt failed (wrong ENCRYPTION_KEY?)', err instanceof Error ? err.message : err);
    return null;
  }
}

export function encryptJson(value: unknown): string {
  return encrypt(JSON.stringify(value));
}

export function decryptJson<T = unknown>(value: string | null | undefined): T | null {
  const plain = decryptOpt(value);
  if (plain === null) return null;
  try {
    return JSON.parse(plain) as T;
  } catch {
    return null;
  }
}

// Отдельный ключ для слепых индексов, производный от ENCRYPTION_KEY
const BLIND_KEY = crypto.createHmac('sha256', KEY).update('blind-index:v1').digest();

/**
 * Слепой индекс (HMAC-SHA256): позволяет искать/дедуплицировать по точному значению
 * (телефон), не храня его в открытом виде.
 */
export function blindIndex(value: string | null | undefined): string | null {
  if (!value) return null;
  return crypto.createHmac('sha256', BLIND_KEY).update(value.trim().toLowerCase()).digest('hex');
}
