import { z } from 'zod';

const password = z
  .string('Укажите пароль')
  .min(8, 'Пароль: минимум 8 символов')
  .max(128, 'Пароль: максимум 128 символов')
  .regex(/[A-Za-zА-Яа-я]/, 'Пароль должен содержать буквы')
  .regex(/\d/, 'Пароль должен содержать цифры');

const otpCode = z.string().trim().regex(/^\d{6}$/, 'Код из приложения: 6 цифр');

export const registerSchema = z.object({
  email: z.email('Неверный email').trim().toLowerCase(),
  username: z
    .string()
    .trim()
    .min(3, 'Логин: минимум 3 символа')
    .max(32)
    .regex(/^[a-zA-Z0-9_.-]+$/, 'Логин: латиница, цифры, _ . -'),
  password,
  role: z.enum(['ADMIN', 'OPERATOR']).optional()
});

export const loginSchema = z.object({
  // email или username
  login: z.string().trim().min(3).max(254),
  password: z.string().min(1).max(128)
});

export const twoFactorVerifySchema = z.object({
  challengeToken: z.string().min(10),
  code: otpCode
});

// Тело может отсутствовать (токен приходит в httpOnly cookie)
export const refreshSchema = z.preprocess(
  v => v ?? {},
  z.object({ refreshToken: z.string().min(20).optional() })
);

export const twoFactorEnableSchema = z.object({ code: otpCode });
export const twoFactorDisableSchema = z.object({ password: z.string().min(1), code: otpCode });

export const changePasswordSchema = z.object({
  currentPassword: z.string().min(1),
  newPassword: password
});

export type RegisterDto = z.infer<typeof registerSchema>;
export type LoginDto = z.infer<typeof loginSchema>;
export type ChangePasswordDto = z.infer<typeof changePasswordSchema>;
