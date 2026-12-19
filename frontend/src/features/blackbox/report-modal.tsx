import { modals } from '@mantine/modals';

import { FromOrder, ReportForm } from './ReportForm';

/** Окно «Отзыв в BlackBox»: из задания (поля заполнятся из заказа) или пустое */
export function openBlackboxReport(orderId?: number, originalId?: string) {
  modals.open({
    title: originalId ? `Отзыв в BlackBox: заказ #${originalId}` : 'Отзыв о покупателе в BlackBox',
    size: 'lg',
    children: orderId ? <FromOrder orderId={orderId} /> : <ReportForm />
  });
}
