import { EventEmitter } from 'node:events';
import type { TicketSeverity, TicketSource } from '@/generated/prisma/enums';

// Внутренняя шина событий: модули сообщают о событиях, не зная о подписчиках (Telegram и т.п.)
export type AppEvents = {
  'ticket.created': [
    {
      id: number;
      title: string;
      dedupeKey?: string | null;
      productIssue?: 'OUT_OF_STOCK' | 'PRICE_CHANGED';
      massage: string | null;
      severity: TicketSeverity;
      source: TicketSource;
      orderId: number | null;
      createdAt: Date;
    }
  ];
};

class TypedEmitter extends EventEmitter {
  override emit<K extends keyof AppEvents>(event: K, ...args: AppEvents[K]): boolean {
    return super.emit(event, ...args);
  }
  override on<K extends keyof AppEvents>(event: K, listener: (...args: AppEvents[K]) => void): this {
    return super.on(event, listener as (...a: unknown[]) => void);
  }
}

export const appEvents = new TypedEmitter();
