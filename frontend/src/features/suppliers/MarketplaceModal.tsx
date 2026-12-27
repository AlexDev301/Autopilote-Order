import { ActionIcon, Button, Divider, Group, Loader, Select, Stack, TagsInput, Text, TextInput } from '@mantine/core';
import { modals } from '@mantine/modals';
import { IconPlus, IconTrash } from '@tabler/icons-react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';

import { suppliersApi, type MarketplaceMapping } from '@/api/services';
import { QueryError } from '@/components/ui';

export function MarketplaceModal({ id }: { id: number }) {
  const query = useQuery({ queryKey: ['suppliers', id, 'marketplace'], queryFn: () => suppliersApi.marketplace(id) });
  if (query.isError) return <QueryError error={query.error} onRetry={() => void query.refetch()} />;
  if (!query.data) return <Loader size="sm" />;
  return <Editor id={id} initial={query.data} />;
}

function Editor({ id, initial }: { id: number; initial: MarketplaceMapping }) {
  const client = useQueryClient();
  const [sites, setSites] = useState(initial.sites);
  const [promotions, setPromotions] = useState(initial.promotions);
  const fields = initial.fields;
  const save = useMutation({
    mutationFn: () => suppliersApi.saveMarketplace(id, { sites, promotions }),
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: ['suppliers', id, 'marketplace'] });
      void client.invalidateQueries({ queryKey: ['orders'] });
      modals.closeAll();
    },
    meta: { successMessage: 'Сопоставления сохранены' }
  });
  const keys = sites.map(row => row.site.trim().replace(/\s+/g, ' ').toLowerCase());
  const invalid = keys.includes('') || keys.length !== new Set(keys).size;
  return (
    <Stack>
      <Text size="sm">
        Для ТТН поставщика. При совпадении названия акции исполнитель отметит «Доставка за рахунок маркетплейса» и укажет номер
        заказа из поля {fields.externalId}. Пустой список акций отключает эту функцию.
      </Text>
      <TagsInput
        label={`Акционная доставка · ${fields.promotion}`}
        description="Введите полное название из CRM и нажмите Enter. Регистр и лишние пробелы не учитываются."
        placeholder="Название акции"
        value={promotions}
        onChange={setPromotions}
        splitChars={[]}
        clearable
        maxTags={200}
      />
      <Divider label="Сопоставление сайтов" />
      {sites.map((row, i) => (
        <Group key={i} gap="xs" align="end" wrap="nowrap">
          <TextInput
            flex={1}
            label={`Сайт · ${fields.site}`}
            value={row.site}
            maxLength={250}
            placeholder="Как в CRM"
            onChange={e => {
              const site = e.currentTarget.value;
              setSites(sites.map((item, n) => (n === i ? { ...item, site } : item)));
            }}
          />
          <Select
            label="Маркетплейс"
            data={['Prom', 'Rozetka']}
            allowDeselect={false}
            value={row.marketplace}
            w={135}
            onChange={v => {
              if (v === 'Prom' || v === 'Rozetka')
                setSites(sites.map((item, n) => (n === i ? { ...item, marketplace: v } : item)));
            }}
          />
          <ActionIcon
            aria-label="Удалить сайт"
            variant="subtle"
            color="red"
            size="lg"
            onClick={() => setSites(sites.filter((_, n) => n !== i))}
          >
            <IconTrash size={17} />
          </ActionIcon>
        </Group>
      ))}
      <Button
        variant="light"
        leftSection={<IconPlus size={16} />}
        disabled={sites.length >= 200}
        onClick={() => setSites([...sites, { site: '', marketplace: 'Prom' }])}
      >
        Добавить сайт
      </Button>
      {invalid && (
        <Text size="sm" c="red">
          Заполните сайты без повторов.
        </Text>
      )}
      <Text size="xs" c="dimmed">
        Если акция совпала, а сайта в списке или номера заказа в CRM нет, оформление остановится.
      </Text>
      <Group justify="end">
        <Button variant="default" onClick={() => modals.closeAll()}>
          Отмена
        </Button>
        <Button disabled={invalid} loading={save.isPending} onClick={() => save.mutate()}>
          Сохранить
        </Button>
      </Group>
    </Stack>
  );
}
