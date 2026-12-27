import {
  ActionIcon,
  Button,
  Card,
  Checkbox,
  Divider,
  Group,
  Loader,
  Select,
  Stack,
  TagsInput,
  Text,
  TextInput
} from '@mantine/core';
import { modals } from '@mantine/modals';
import { IconPlus, IconTrash } from '@tabler/icons-react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';

import { siteApi, suppliersApi, type MarketplaceMapping } from '@/api/services';
import { QueryError } from '@/components/ui';
import { catalogKey, keyOf, marketNames } from '@/features/crm/site-catalog';

export function MarketplaceModal({ id }: { id: number }) {
  const query = useQuery({ queryKey: ['suppliers', id, 'marketplace'], queryFn: () => suppliersApi.marketplace(id) });
  if (query.isError) return <QueryError error={query.error} onRetry={() => void query.refetch()} />;
  if (!query.data) return <Loader size="sm" />;
  return <Editor id={id} initial={query.data} />;
}

function Editor({ id, initial }: { id: number; initial: MarketplaceMapping }) {
  const client = useQueryClient();
  const catalog = useQuery({ queryKey: catalogKey, queryFn: siteApi.get });
  const [sites, setSites] = useState(initial.sites);
  const [links, setLinks] = useState(initial.links ?? []);
  const [promotions, setPromotions] = useState(initial.promotions);
  const fields = initial.fields;
  const save = useMutation({
    mutationFn: () => suppliersApi.saveMarketplace(id, { sites, promotions, links }),
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: ['suppliers', id, 'marketplace'] });
      void client.invalidateQueries({ queryKey: ['orders'] });
      modals.closeAll();
    },
    meta: { successMessage: 'Сопоставления сохранены' }
  });
  const rows = catalog.data?.sites ?? [];
  const names = marketNames([...rows, ...links, ...sites].map(row => row.marketplace));
  const keys = sites.map(row => keyOf(row.site));
  const invalid = keys.includes('') || keys.length !== new Set(keys).size || sites.some(row => !row.marketplace);
  const available = names.filter(name => !links.some(l => keyOf(l.marketplace) === keyOf(name)));
  const updateLink = (i: number, patch: Partial<MarketplaceMapping['links'][number]>) =>
    setLinks(links.map((row, n) => (n === i ? { ...row, ...patch } : row)));
  const options = new Map<string, string>();
  for (const row of rows) {
    const value = row.id || row.name;
    const title = row.id ? row.id + ' · ' + row.name : row.name;
    if (!options.has(value)) options.set(value, title + (row.active ? '' : ' (архив)'));
  }
  for (const s of sites) if (s.site && !options.has(s.site)) options.set(s.site, s.site);
  const choices = [...options].map(([value, label]) => ({ value, label }));
  return (
    <Stack>
      <Text size="sm">
        Общие сопоставления находятся в «SalesDrive CRM → Сайты». Подключите нужные маркетплейсы один раз для всех их
        сайтов.
      </Text>
      {catalog.isError && <QueryError error={catalog.error} onRetry={() => void catalog.refetch()} />}
      <TagsInput
        label={`Акционная доставка · ${fields.promotion}`}
        description="Для ТТН поставщика. Введите название акции и нажмите Enter. Пустой список отключает акционную доставку."
        placeholder="Например, SMART"
        value={promotions}
        onChange={setPromotions}
        splitChars={[]}
        clearable
        maxTags={200}
      />
      <Divider label="Доступные маркетплейсы" />
      {links.map((row, i) => (
        <Card key={row.marketplace} p="sm" withBorder>
          <Stack gap="xs">
            <Group align="center" wrap="nowrap">
              <Text fw={600} size="sm" flex={1}>
                {row.marketplace}
              </Text>
              <ActionIcon
                variant="subtle"
                color="red"
                aria-label={`Отключить ${row.marketplace}`}
                onClick={() => setLinks(links.filter((_, n) => n !== i))}
              >
                <IconTrash size={16} />
              </ActionIcon>
            </Group>
            <TextInput
              label="Название у поставщика"
              placeholder={row.marketplace}
              maxLength={100}
              value={row.supplierName}
              onChange={e => updateLink(i, { supplierName: e.currentTarget.value })}
            />
            <Checkbox
              label={`Вводить ID заказа из ${fields.externalId}`}
              checked={row.requireExternalId}
              onChange={e => updateLink(i, { requireExternalId: e.currentTarget.checked })}
            />
          </Stack>
        </Card>
      ))}
      {available.length > 0 && (
        <Select
          aria-label="Подключить маркетплейс"
          placeholder="Подключить маркетплейс"
          searchable
          value={null}
          data={available}
          onChange={marketplace => {
            if (marketplace && available.includes(marketplace))
              setLinks([...links, { marketplace, supplierName: '', requireExternalId: true }]);
          }}
        />
      )}
      <Text size="xs" c="dimmed">
        Для OptDrop оставьте ввод ID включённым. Если акция совпала, а связь или обязательный ID отсутствуют, шаблон
        OptDrop остановит оформление.
      </Text>
      <Divider label="Исключения по сайтам" />
      <Text size="xs" c="dimmed">
        Только для особых случаев. Исключение действует даже без общей связи и имеет приоритет. Старые настройки
        сохранены здесь. По умолчанию для исключений требуется ID заказа.
      </Text>
      {sites.map((row, i) => (
        <Group key={i} gap="xs" wrap="nowrap" align="end">
          <Select
            flex={1}
            style={{ minWidth: 0 }}
            label={`Сайт · ${fields.site}`}
            placeholder="Выберите сайт"
            searchable
            allowDeselect={false}
            value={row.site || null}
            data={choices}
            onChange={val => {
              if (val) setSites(sites.map((s, n) => (n === i ? { ...s, site: val } : s)));
            }}
          />
          <Select
            label="Маркетплейс"
            data={names}
            searchable
            allowDeselect={false}
            placeholder="Выберите"
            value={names.find(m => keyOf(m) === keyOf(row.marketplace)) ?? null}
            w="34%"
            onChange={v => {
              if (v) setSites(sites.map((s, n) => (n === i ? { ...s, marketplace: v } : s)));
            }}
          />
          <ActionIcon
            aria-label="Удалить исключение"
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
        disabled={!rows.length || sites.length >= 200}
        onClick={() => setSites([...sites, { site: '', marketplace: '' }])}
      >
        Добавить исключение
      </Button>
      {invalid && (
        <Text size="sm" c="red">
          Выберите маркетплейсы и укажите сайты без повторов.
        </Text>
      )}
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
