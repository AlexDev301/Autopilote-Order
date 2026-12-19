import {
  Alert,
  Badge,
  Button,
  Card,
  Code,
  Group,
  Loader,
  Skeleton,
  Stack,
  Table,
  Text,
  TextInput,
  Title
} from '@mantine/core';
import { useDebouncedValue } from '@mantine/hooks';
import { IconInfoCircle, IconMapPin, IconRefresh, IconSearch } from '@tabler/icons-react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';

import { qk } from '@/api/query-keys';
import { novaposhtaApi } from '@/api/services';
import { QueryError } from '@/components/ui';
import { formatDateTime } from '@/lib/format';

/**
 * Справочник отделений Новой почты: загружается целиком по таймеру (NOVAPOSHTA_SYNC_INTERVAL_HOURS) и кнопкой.
 * Шаблон берёт из него название отделения по коду из заявки (delivery.branchName) - так выбираются и пункты без номера.
 */
export function NovaPoshtaCard({ readOnly }: { readOnly: boolean }) {
  const queryClient = useQueryClient();
  const status = useQuery({
    queryKey: qk.novaposhta.status,
    queryFn: novaposhtaApi.status,
    // Пока идёт загрузка - обновляем состояние
    refetchInterval: q => (q.state.data?.isRunning ? 5_000 : false)
  });
  const sync = useMutation({
    mutationFn: novaposhtaApi.sync,
    onSettled: () => void queryClient.invalidateQueries({ queryKey: ['novaposhta'] }),
    meta: { successMessage: 'Загрузка справочника запущена - займёт несколько минут' }
  });
  const [q, setQ] = useState('');
  const [debounced] = useDebouncedValue(q.trim(), 400);
  const found = useQuery({
    queryKey: qk.novaposhta.search(debounced),
    queryFn: () => novaposhtaApi.search(debounced),
    enabled: debounced.length >= 2
  });

  const s = status.data;
  const running = Boolean(s?.isRunning) || sync.isPending;

  return (
    <Card>
      <Group gap="xs" mb={4}>
        <IconMapPin size={20} />
        <Title order={3}>Справочник Новой почты</Title>
      </Group>
      <Text size="sm" c="dimmed" mb="md">
        Отделения, пункты и населённые пункты Новой почты - с названиями, как в списках на сайтах поставщиков. По кодам
        из заявки шаблон берёт отсюда строку города (<Code>delivery.cityLabel</Code>: «Томилівка (село) Київська
        область») и название отделения (<Code>delivery.branchName</Code>) и выбирает их на сайте точно - в том числе
        сёла-тёзки и пункты без номера. Справочник загружается целиком по таймеру; при сборке плана в Новую почту сервис
        не обращается.
      </Text>

      {status.isPending && <Skeleton h={80} radius="md" />}
      {status.isError && <QueryError error={status.error} onRetry={() => void status.refetch()} />}
      {s && (
        <Stack gap="sm">
          {!s.enabled && (
            <Alert variant="light" color="gray" icon={<IconInfoCircle size={18} />}>
              Справочник выключен (<Code>NOVAPOSHTA_LOOKUP_ENABLED=false</Code>): шаблон выбирает отделение по номеру.
            </Alert>
          )}
          {s.enabled && !s.hasApiKey && (
            <Alert variant="light" color="yellow" icon={<IconInfoCircle size={18} />}>
              Не задан ключ API Новой почты (<Code>NOVAPOSHTA_API_KEY</Code> в .env, кабинет НП → Настройки →
              Безопасность). Без ключа Новая почта может не отдать справочник.
            </Alert>
          )}
          <Group gap="lg" wrap="wrap" align="flex-start">
            <Stat label="Отделений в базе" value={s.count.toLocaleString('uk-UA')} />
            <Stat label="Населённых пунктов" value={s.citiesCount.toLocaleString('uk-UA')} />
            <Stat
              label="Загружен"
              value={s.lastSuccessAt ? formatDateTime(s.lastSuccessAt) : 'ещё не загружался'}
              hint={s.lastSuccessAt && s.lastRemoved ? `закрытых удалено: ${s.lastRemoved}` : undefined}
            />
            <Stat
              label="Следующая загрузка"
              value={
                s.intervalHours > 0 ? (s.nextAt ? formatDateTime(s.nextAt) : 'в ближайшие минуты') : 'только кнопкой'
              }
              hint={s.intervalHours > 0 ? `раз в ${s.intervalHours} ч` : 'NOVAPOSHTA_SYNC_INTERVAL_HOURS=0'}
            />
            {running && (
              <Badge color="blue" variant="light" leftSection={<Loader size={10} />}>
                загружается{s.startedAt ? ` с ${formatDateTime(s.startedAt)}` : ''}
              </Badge>
            )}
          </Group>
          {s.lastError && (
            <Text size="sm" c="red">
              Ошибка {formatDateTime(s.lastErrorAt)}: {s.lastError}
            </Text>
          )}
          {!readOnly && (
            <Group>
              <Button
                leftSection={<IconRefresh size={16} />}
                loading={running}
                disabled={!s.enabled}
                onClick={() => sync.mutate()}
              >
                Обновить справочник сейчас
              </Button>
              <Text size="xs" c="dimmed">
                Несколько минут: десятки тысяч отделений
              </Text>
            </Group>
          )}

          <TextInput
            mt="sm"
            label="Проверить отделение"
            description="Город, номер, улица или код отделения из заявки - покажет, какое название получит шаблон"
            placeholder="напр. Київ 931 или Центральна 34а"
            leftSection={<IconSearch size={16} />}
            rightSection={found.isFetching ? <Loader size={14} /> : null}
            value={q}
            onChange={e => setQ(e.currentTarget.value)}
            maw={520}
          />
          {found.isError && <QueryError error={found.error} />}
          {found.data &&
            debounced.length >= 2 &&
            (found.data.length === 0 ? (
              <Text size="sm" c="dimmed">
                Не найдено
              </Text>
            ) : (
              <Table.ScrollContainer minWidth={640}>
                <Table striped>
                  <Table.Thead>
                    <Table.Tr>
                      <Table.Th>Город</Table.Th>
                      <Table.Th w={70}>№</Table.Th>
                      <Table.Th>Название (delivery.branchName)</Table.Th>
                      <Table.Th>Код (branchRef)</Table.Th>
                    </Table.Tr>
                  </Table.Thead>
                  <Table.Tbody>
                    {found.data.map(w => (
                      <Table.Tr key={w.ref}>
                        <Table.Td>{w.cityName ?? '-'}</Table.Td>
                        <Table.Td>{w.number ?? '-'}</Table.Td>
                        <Table.Td>
                          <Text size="sm">{w.description}</Text>
                        </Table.Td>
                        <Table.Td>
                          <Text size="xs" ff="monospace" c="dimmed">
                            {w.ref}
                          </Text>
                        </Table.Td>
                      </Table.Tr>
                    ))}
                  </Table.Tbody>
                </Table>
              </Table.ScrollContainer>
            ))}
        </Stack>
      )}
    </Card>
  );
}

function Stat({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return (
    <div>
      <Text size="xs" c="dimmed" tt="uppercase" fw={600}>
        {label}
      </Text>
      <Text size="sm" fw={500}>
        {value}
      </Text>
      {hint && (
        <Text size="xs" c="dimmed">
          {hint}
        </Text>
      )}
    </div>
  );
}
