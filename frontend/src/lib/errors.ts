import { AxiosError } from 'axios';

/** Тело ошибки бэкенда: { message, details } или ошибка валидации { message, errors: { body: { field: [..] } } } */
interface ApiErrorBody {
  message?: string;
  details?: unknown;
  errors?: Partial<Record<'body' | 'query' | 'params', Record<string, string[]>>>;
}

function body(error: unknown): ApiErrorBody | undefined {
  if (error instanceof AxiosError && error.response?.data && typeof error.response.data === 'object') {
    return error.response.data as ApiErrorBody;
  }
  return undefined;
}

export function getHttpStatus(error: unknown): number | undefined {
  return error instanceof AxiosError ? error.response?.status : undefined;
}

/** Понятный человеку текст ошибки для уведомления или Alert */
export function getErrorMessage(error: unknown, fallback = 'Что-то пошло не так'): string {
  if (error instanceof AxiosError) {
    if (error.code === 'ECONNABORTED') return 'Сервер не ответил вовремя';
    if (!error.response) return 'Нет связи с сервером';
    const status = error.response.status;
    const data = body(error);
    if (status === 429) {
      const retry = error.response.headers['retry-after'] as string | undefined;
      return retry ? `Слишком много запросов, повторите через ${retry} с` : 'Слишком много запросов, повторите позже';
    }
    // Для ошибки валидации добавляем первое сообщение по полю - так понятнее, что не так
    const firstField = data?.errors?.body ?? data?.errors?.query;
    const firstMsg = firstField ? Object.values(firstField)[0]?.[0] : undefined;
    if (data?.message && firstMsg && data.message === 'Validation failed') return firstMsg;
    if (data?.message) return data.message;
    if (status === 403) return 'Недостаточно прав';
    if (status === 404) return 'Не найдено';
    if (status >= 500) return 'Ошибка сервера';
  }
  if (error instanceof Error && error.message) return error.message;
  return fallback;
}

/**
 * Ошибки валидации по полям - для form.setErrors().
 * Ключи бэкенда совпадают с именами полей формы: { password: ['Пароль: минимум 8 символов'] }.
 */
export function getFieldErrors(error: unknown): Record<string, string> {
  const fields = body(error)?.errors?.body;
  if (!fields) return {};
  return Object.fromEntries(
    Object.entries(fields)
      .filter(([, msgs]) => msgs.length > 0)
      .map(([field, msgs]) => [field, msgs[0] as string])
  );
}
