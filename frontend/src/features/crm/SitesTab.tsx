import {
  ActionIcon,
  Alert,
  Select,
  Badge,
  Button,
  Card,
  Group,
  Loader,
  Pagination,
  Stack,
  Table,
  Text,
  TextInput,
  Title
} from '@mantine/core';
import { IconCloudDownload, IconPlus, IconSearch, IconTrash } from '@tabler/icons-react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';

import { siteApi, type CrmSite, type SiteCatalog } from '@/api/services';
import { QueryError } from '@/components/ui';
import { directoryKey, useDirectory } from './market-queries';
import { AddMarket } from './MarketDirectory';
import { catalogKey, keyOf, marketNames, mergeSites } from './site-catalog';

export function SitesTab() {
  const query = useQuery({ queryKey: catalogKey, queryFn: siteApi.get });
  if (query.isError) return <QueryError error={query.error} onRetry={() => void query.refetch()} />;
  if (!query.data) return <Loader size="sm" />;
  return <Catalog initial={query.data} />;
}

function Catalog({ initial }: { initial: SiteCatalog }) {
  const client = useQueryClient();
  const directory = useDirectory();
  const [saved, setSaved] = useState(initial);
  const [rows, setRows] = useState(initial.sites);
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const [notice, setNotice] = useState('');
  const save = useMutation({
    mutationFn: () => siteApi.save({ ...saved, sites: rows }),
    onSuccess: data => {
      setSaved(data);
      setRows(data.sites);
      client.setQueryData(catalogKey, data);
      void client.invalidateQueries({ queryKey: directoryKey });
      void client.invalidateQueries({ queryKey: ['orders'] });
      setNotice('');
    },
    meta: { successMessage: 'Справочник сайтов сохранён' }
  });
  const load = useMutation({
    mutationFn: siteApi.preview,
    onSuccess: data => {
      if (data.field !== saved.field) {
        setNotice('Поле CRM изменилось. Обновите страницу.');
        return;
      }
      const next = mergeSites(rows, data.sites);
      setRows(next);
      setSearch('');
      setPage(1);
      setNotice(
        `Получено сайтов: ${data.sites.length}. Добавлено: ${next.length - rows.length}. Проверьте сопоставления и нажмите «Сохранить».`
      );
    }
  });
  const pending = save.isPending || load.isPending;
  const names = marketNames((directory.data?.items ?? []).map(item => item.name));
  const keys = rows.map(row => (row.id ? 'id:' + row.id : 'name:' + keyOf(row.name)));
  const invalid =
    rows.some(row => !row.name.trim() || (row.id && !/^\d{1,30}$/.test(row.id))) ||
    keys.length !== new Set(keys).size ||
    rows.length > 2000;
  const filtered = rows
    .map((row, index) => ({ row, index }))
    .filter(({ row }) => keyOf([row.id, row.name, row.marketplace].join(' ')).includes(keyOf(search)));
  const pages = Math.max(1, Math.ceil(filtered.length / 20));
  const current = Math.min(page, pages);
  const update = (i: number, patch: Partial<CrmSite>) =>
    setRows(rows.map((r, n) => (n === i ? { ...r, ...patch } : r)));
  const dirty = rows !== saved.sites;
  return (
    <Card p="lg">
      <Stack>
        <Group justify="space-between">
          <Group gap="xs">
            <Title order={4}>Сайты и маркетплейсы</Title>
            <Badge variant="light">{saved.field}</Badge>
          </Group>
          <Group gap="xs">
            <AddMarket directory={directory.data} disabled={pending} />
            <Button
              variant="light"
              leftSection={<IconCloudDownload size={17} />}
              onClick={() => load.mutate()}
              loading={load.isPending}
              disabled={save.isPending || invalid}
            >
              Загрузить из SalesDrive
            </Button>
            <Button
              onClick={() => save.mutate()}
              loading={save.isPending}
              disabled={!dirty || invalid || load.isPending}
            >
              Сохранить
            </Button>
          </Group>
        </Group>
        <Text size="sm" c="dimmed">
          Выберите площадку из общего справочника. Переименовать или удалить её можно на вкладке «Маркетплейсы».
          Загрузка расходует один запрос CRM. Сопоставления сохраняются по ID, отсутствующие в ответе сайты помечаются
          как архивные.
        </Text>
        {directory.isError && <QueryError error={directory.error} onRetry={() => void directory.refetch()} />}
        {notice && <Alert>{notice}</Alert>}
        <Group justify="space-between">
          <TextInput
            placeholder="ID, сайт или маркетплейс"
            aria-label="Поиск сайта"
            leftSection={<IconSearch size={16} />}
            value={search}
            onChange={e => {
              setSearch(e.currentTarget.value);
              setPage(1);
            }}
          />
          <Text size="sm" c="dimmed">
            Сопоставлено {rows.filter(r => r.marketplace.trim()).length} из {rows.length}
          </Text>
          <Button
            variant="default"
            leftSection={<IconPlus size={16} />}
            disabled={pending || rows.length >= 2000}
            onClick={() => {
              setRows([{ id: '', name: '', marketplace: '', active: true }, ...rows]);
              setPage(1);
              setSearch('');
            }}
          >
            Добавить сайт
          </Button>
        </Group>
        {invalid && (
          <Text size="sm" c="red">
            Заполните названия и проверьте числовые ID. ID и сайты без ID не должны повторяться. Максимум 2000 строк.
          </Text>
        )}
        <Table.ScrollContainer minWidth={590}>
          <Table verticalSpacing="xs">
            <Table.Thead>
              <Table.Tr>
                <Table.Th w={120}>ID в CRM</Table.Th>
                <Table.Th>Название сайта</Table.Th>
                <Table.Th w="31%">Маркетплейс</Table.Th>
                <Table.Th w={42} />
              </Table.Tr>
            </Table.Thead>
            <Table.Tbody>
              {filtered.slice((current - 1) * 20, current * 20).map(({ row, index: i }) => (
                <Table.Tr key={i}>
                  <Table.Td>
                    <TextInput
                      aria-label={`ID сайта ${i + 1}`}
                      placeholder="Без ID"
                      value={row.id}
                      disabled={pending}
                      maxLength={30}
                      onChange={e => update(i, { id: e.currentTarget.value.trim() })}
                    />
                  </Table.Td>
                  <Table.Td>
                    <TextInput
                      aria-label={`Название сайта ${i + 1}`}
                      value={row.name}
                      maxLength={250}
                      disabled={pending}
                      onChange={e => update(i, { name: e.currentTarget.value })}
                    />
                    {!row.active && (
                      <Badge color="gray" size="xs">
                        Архив
                      </Badge>
                    )}
                  </Table.Td>
                  <Table.Td>
                    <Select
                      aria-label={`Маркетплейс сайта ${row.name || i + 1}`}
                      placeholder="Выберите маркетплейс"
                      searchable
                      nothingFoundMessage="Добавьте маркетплейс в справочник"
                      data={names}
                      value={names.find(v => keyOf(v) === keyOf(row.marketplace)) ?? null}
                      disabled={pending || !directory.data}
                      clearable
                      onChange={value => update(i, { marketplace: value ?? '' })}
                    />
                  </Table.Td>
                  <Table.Td>
                    <ActionIcon
                      color="red"
                      variant="subtle"
                      aria-label={`Удалить сайт ${i + 1}`}
                      disabled={pending}
                      onClick={() => setRows(rows.filter((_, n) => n !== i))}
                    >
                      <IconTrash size={16} />
                    </ActionIcon>
                  </Table.Td>
                </Table.Tr>
              ))}
            </Table.Tbody>
          </Table>
        </Table.ScrollContainer>
        {!filtered.length && (
          <Text c="dimmed" size="sm" ta="center">
            {rows.length ? 'Сайты не найдены' : 'Загрузите список из CRM или добавьте сайт вручную.'}
          </Text>
        )}
        <Group justify="space-between">
          {pages > 1 && <Pagination total={pages} value={current} onChange={setPage} />}
          {dirty && (
            <Button
              variant="subtle"
              color="gray"
              disabled={pending}
              onClick={() => {
                setRows(saved.sites);
                setNotice('');
                setPage(1);
                setSearch('');
              }}
            >
              Отменить изменения
            </Button>
          )}
        </Group>
      </Stack>
    </Card>
  );
}
