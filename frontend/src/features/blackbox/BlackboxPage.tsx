import { IconUserSearch } from '@tabler/icons-react';

import { PageHeader } from '@/components/ui';
import { BlackboxTab } from '@/features/crm/BlackboxTab';

/** BlackBox - отдельная страница (раньше была вкладкой в SalesDrive CRM) */
export default function BlackboxPage() {
  return (
    <>
      <PageHeader
        title="BlackBox"
        description="Проверка покупателей по чёрному списку blackbox.net.ua и отзывы о покупателях"
        icon={IconUserSearch}
      />
      <BlackboxTab />
    </>
  );
}
