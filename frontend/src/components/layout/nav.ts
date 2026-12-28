import {
  IconAdjustmentsHorizontal,
  IconApi,
  IconWallet,
  IconServer,
  IconBook,
  IconBuildingStore,
  IconFiles,
  IconLayoutDashboard,
  IconChartBar,
  IconListCheck,
  IconPlugConnected,
  IconTicket,
  IconUserCircle,
  IconUsers,
  IconUserSearch
} from '@tabler/icons-react';
import type { ComponentType } from 'react';

import type { UserRole } from '@/api/types';

export interface NavItem {
  to: string;
  label: string;
  icon: ComponentType<{ size?: number | string; stroke?: number }>;
  /** Если задано - пункт виден только этим ролям */
  roles?: UserRole[];
}

export const NAV_SECTIONS: { title: string; links: NavItem[] }[] = [
  {
    title: 'Работа',
    links: [
      { to: '/', label: 'Обзор', icon: IconLayoutDashboard },
      { to: '/orders', label: 'Задания', icon: IconListCheck },
      { to: '/analytics', label: 'Аналитика', icon: IconChartBar },
      { to: '/tickets', label: 'Тикеты', icon: IconTicket },
      { to: '/files', label: 'Файлы', icon: IconFiles }
    ]
  },
  {
    title: 'Настройка',
    links: [
      { to: '/suppliers', label: 'Поставщики', icon: IconBuildingStore },
      { to: '/marketplaces', label: 'Маркетплейсы', icon: IconWallet, roles: ['ADMIN'] },
      { to: '/crm', label: 'SalesDrive CRM', icon: IconPlugConnected },
      { to: '/blackbox', label: 'BlackBox', icon: IconUserSearch },
      { to: '/settings', label: 'Настройки', icon: IconAdjustmentsHorizontal },
      { to: '/docs', label: 'Документация', icon: IconBook }
    ]
  },
  {
    title: 'Доступ',
    links: [
      { to: '/runners', label: 'Исполнители', icon: IconServer, roles: ['ADMIN'] },
      { to: '/api-keys', label: 'API-ключи', icon: IconApi, roles: ['ADMIN'] },
      { to: '/users', label: 'Пользователи', icon: IconUsers, roles: ['ADMIN'] },
      { to: '/account', label: 'Мой кабинет', icon: IconUserCircle }
    ]
  }
];
