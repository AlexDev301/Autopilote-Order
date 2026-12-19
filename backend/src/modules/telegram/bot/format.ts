import type { TaskStatus, TicketSeverity } from '@/generated/prisma/enums';

/** Экранирование для parse_mode=HTML */
export function esc(value: unknown): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

export function cut(value: string | null | undefined, max: number) {
  if (!value) return '';
  return value.length > max ? `${value.slice(0, max - 1)}…` : value;
}

/** В Telegram телефон покупателя показываем частично */
export function maskPhone(phone: string | null | undefined) {
  if (!phone) return '-';
  const d = phone.replace(/\D/g, '');
  if (d.length < 7) return '***';
  return `+${d.slice(0, 5)}***${d.slice(-4)}`;
}

export const TASK_STATUS_LABEL: Record<TaskStatus, string> = {
  NEW: '🆕 Новое',
  PROCESSING: '⚙️ В работе',
  WAITING_TTN: '⏳ Ждём ТТН',
  TTN_RECEIVED: '🏷 ТТН получена',
  COMPLETED: '✅ Выполнено',
  FAILED: '❌ Ошибка',
  CANCELED: '🚫 Снято',
  AWAITING_DECISION: '✋ Ждёт решения оператора',
  OWN_STOCK: '🏠 Со своего склада'
};

export const SEVERITY_LABEL: Record<TicketSeverity, string> = {
  LOW: '⚪️ LOW',
  MEDIUM: '🟡 MEDIUM',
  HIGH: '🟠 HIGH',
  CRITICAL: '🔴 CRITICAL'
};

export const SEVERITY_RANK: Record<TicketSeverity, number> = { LOW: 0, MEDIUM: 1, HIGH: 2, CRITICAL: 3 };

const kyivFmt = new Intl.DateTimeFormat('ru-RU', {
  timeZone: 'Europe/Kyiv',
  day: '2-digit',
  month: '2-digit',
  hour: '2-digit',
  minute: '2-digit'
});

export function fmtDate(d: Date | string | null | undefined) {
  if (!d) return '-';
  return kyivFmt.format(new Date(d));
}

export function ago(d: Date | string | null | undefined) {
  if (!d) return 'никогда';
  const sec = Math.round((Date.now() - new Date(d).getTime()) / 1000);
  if (sec < 60) return `${sec} с назад`;
  if (sec < 3600) return `${Math.round(sec / 60)} мин назад`;
  if (sec < 86400) return `${Math.round(sec / 3600)} ч назад`;
  return fmtDate(d);
}
