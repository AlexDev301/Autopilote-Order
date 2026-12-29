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
import { directoryKey, useDirectory } from '@/features/crm/market-queries';
import { AddMarket } from '@/features/crm/MarketDirectory';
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
  const directory = useDirectory();
  const [sites, setSites] = useState(initial.sites);
  const [links, setLinks] = useState(initial.links ?? []);
  const [promotions, setPromotions] = useState(initial.promotions);
  const fields = initial.fields;
  const save = useMutation({
    mutationFn: () => suppliersApi.saveMarketplace(id, { sites, promotions, links }),
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: ['suppliers', id, 'marketplace'] });
      void client.invalidateQueries({ queryKey: ['orders'] });
      void client.invalidateQueries({ queryKey: directoryKey });
      modals.closeAll();
    },
    meta: { successMessage: 'Сопоставления сохранены' }
  });
  const rows = catalog.data?.sites ?? [];
  const names = marketNames((directory.data?.items ?? []).map(item => item.name));
  const keys = sites.map(row => keyOf(row.site));
  const invalid = keys.includes('') || keys.length !== new Set(keys).size || sites.some(row => !row.marketplace);
  const available = names.filter(name => !links.some(l => keyOf(l.marketplace) === keyOf(name)));
  const connect = (marketplace: string) =>
    setLinks(current =>
      current.some(link => keyOf(link.marketplace) === keyOf(marketplace))
        ? current
        : [...current, { marketplace, supplierName: '', requireExternalId: true }]
    );
  const overrides = new Map(sites.map(s => [keyOf(s.site), s.marketplace]));
  const counts = new Map<string, number>();
  for (const { name } of rows) counts.set(keyOf(name), (counts.get(keyOf(name)) ?? 0) + 1);
  const byMarket = new Map<string, string[]>();
  for (const row of rows) {
    const name = keyOf(row.name);
    const byName = !/^\d+$/.test(name) && counts.get(name) === 1 ? overrides.get(name) : undefined;
    const market = keyOf((row.id && overrides.get(row.id)) || byName || row.marketplace);
    if (!market) continue;
    if (!byMarket.has(market)) byMarket.set(market, []);
    byMarket.get(market)!.push((row.id ? row.id + ' · ' : '') + row.name + (row.active ? '' : ' (архив)'));
  }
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
        Подключите маркетплейс из справочника SalesDrive CRM. Сайты берутся из вкладки «Сайты». Для отдельного сайта
        можно выбрать другую площадку ниже.
      </Text>
      {directory.isError && <QueryError error={directory.error} onRetry={() => void directory.refetch()} />}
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
      <Group align="end">
        <Select
          flex={1}
          miw={200}
          aria-label="Подключить маркетплейс"
          placeholder="Подключить маркетплейс"
          searchable
          value={null}
          disabled={!directory.data || links.length >= 200}
          data={available}
          nothingFoundMessage={names.length ? 'Нет доступных вариантов' : 'Сначала добавьте маркетплейс'}
          onChange={value => {
            if (value) connect(value);
          }}
        />
        <AddMarket directory={directory.data} disabled={links.length >= 200} onAdd={connect} />
      </Group>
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
            <Text size="xs" c="dimmed" style={{ overflowWrap: 'anywhere' }}>
              Сайты CRM · {byMarket.get(keyOf(row.marketplace))?.join(', ') || 'Нет привязок'}
            </Text>
            <TextInput
              label="Название у поставщика"
              description="Точный пункт в списке поставщика. Оставьте пустым, если название совпадает."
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
      <Text size="xs" c="dimmed">
        Если акция совпала, а связь или обязательный ID отсутствует, шаблон OptDrop остановит оформление.
      </Text>
      <Divider label="Привязки отдельных сайтов" />
      <Text size="xs" c="dimmed">
        Здесь можно изменить маркетплейс сайта только для этого поставщика. Такая привязка имеет приоритет над общей.
        Если площадка не подключена выше, используется её название из справочника и требуется ID заказа.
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
        disabled={!rows.length || !names.length || sites.length >= 200}
        onClick={() => setSites([...sites, { site: '', marketplace: '' }])}
      >
        Привязать сайт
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
        <Button
          disabled={invalid || !directory.data || !catalog.data}
          loading={save.isPending}
          onClick={() => save.mutate()}
        >
          Сохранить
        </Button>
      </Group>
    </Stack>
  );
}
