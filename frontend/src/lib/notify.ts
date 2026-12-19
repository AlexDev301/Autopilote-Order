import { notifications } from '@mantine/notifications';

import { getErrorMessage } from './errors';

/** Единый стиль уведомлений: успех - зелёное, ошибка - красное с текстом от сервера */
export const notify = {
  success(message: string, title?: string) {
    notifications.show({ color: 'teal', title, message, autoClose: 3500 });
  },
  info(message: string, title?: string) {
    notifications.show({ color: 'blue', title, message, autoClose: 4500 });
  },
  error(error: unknown, title = 'Ошибка') {
    notifications.show({ color: 'red', title, message: getErrorMessage(error), autoClose: 7000 });
  }
};
