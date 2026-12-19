import type { SupplierStatus, SupplierStatusColor } from '@/api/types';

export const STATUS_COLOR_LABEL: Record<SupplierStatusColor, string> = {
  red: 'Красный',
  orange: 'Оранжевый',
  yellow: 'Жёлтый',
  teal: 'Зелёный',
  blue: 'Синий',
  violet: 'Фиолетовый',
  gray: 'Серый'
};

/** Цвет статуса: выбранный или авто - отмена красный, конечный зелёный, остальные синий (как на сервере) */
export function autoStatusColor(s: Pick<SupplierStatus, 'color' | 'isCancel' | 'isFinal'>): SupplierStatusColor {
  if (s.color) return s.color;
  if (s.isCancel) return 'red';
  if (s.isFinal) return 'teal';
  return 'blue';
}
