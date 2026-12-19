import { z } from 'zod';

/** Только http(s)-ссылки: javascript:, data:, file: и т.п. не принимаем */
export const httpUrl = z.url({ protocol: /^https?$/, error: 'Нужна ссылка http(s)://' });
