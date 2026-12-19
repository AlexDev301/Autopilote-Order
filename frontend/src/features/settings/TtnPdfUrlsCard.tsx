import { ActionIcon, Alert, Card, Group, Skeleton, Stack, Table, Text, TextInput, Title, Tooltip } from '@mantine/core';
import { IconCheck, IconFileTypePdf, IconInfoCircle } from '@tabler/icons-react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { AxiosError } from 'axios';
import { useState } from 'react';

import { qk } from '@/api/query-keys';
import { dictionariesApi } from '@/api/services';
import type { DictionaryItem } from '@/api/types';
import { QueryError } from '@/components/ui';

/** Ошибка поля ttnPdfUrl из ответа сервера (400) */
function urlError(e: unknown): string | null {
  if (!(e instanceof AxiosError)) return null;
  const body = (e.response?.data as { errors?: { body?: Record<string, string[]> } } | undefined)?.errors?.body;
  return body?.ttnPdfUrl?.[0] ?? null;
}

/**
 * Ссылки на PDF ТТН для каждого способа доставки. PDF скачивается, когда поставщику нужен файл нашей ТТН.
 * Пусто: для Новой почты - ссылка из настроек сервера (SALESDRIVE_TTN_PDF_URL), для остальных PDF не скачивается.
 */
export function TtnPdfUrlsCard({ readOnly }: { readOnly: boolean }) {
  const delivery = useQuery({ queryKey: qk.dictionaries.delivery, queryFn: dictionariesApi.deliveryMethods });
  return (
    <Card>
      <Group gap="xs" mb={4}>
        <IconFileTypePdf size={20} />
        <Title order={3}>PDF ТТН по способам доставки</Title>
      </Group>
      <Text size="sm" c="dimmed" mb="md">
        Откуда скачивать PDF нашей ТТН, если поставщику нужен файл. <code>{'{base}'}</code> - адрес SalesDrive,{' '}
        <code>{'{ttn}'}</code> - номер ТТН. Пусто: для Новой почты - ссылка из настроек сервера, для остальных служб PDF
        не скачивается (файл загружают вручную).
      </Text>
      {delivery.isPending && <Skeleton h={160} radius="md" />}
      {delivery.isError && <QueryError error={delivery.error} onRetry={() => void delivery.refetch()} />}
      {delivery.data && delivery.data.length === 0 && (
        <Alert variant="light" color="yellow" icon={<IconInfoCircle size={18} />}>
          Способов доставки нет: импортируйте справочники (SalesDrive CRM → Справочники).
        </Alert>
      )}
      {delivery.data && delivery.data.length > 0 && (
        <Table.ScrollContainer minWidth={640}>
          <Table verticalSpacing="xs">
            <Table.Thead>
              <Table.Tr>
                <Table.Th w={220}>Способ доставки</Table.Th>
                <Table.Th>Ссылка на PDF</Table.Th>
              </Table.Tr>
            </Table.Thead>
            <Table.Tbody>
              {delivery.data.map(m => (
                <UrlRow key={`${m.id}:${m.ttnPdfUrl ?? ''}`} method={m} readOnly={readOnly} />
              ))}
            </Table.Tbody>
          </Table>
        </Table.ScrollContainer>
      )}
    </Card>
  );
}

function UrlRow({ method, readOnly }: { method: DictionaryItem; readOnly: boolean }) {
  const queryClient = useQueryClient();
  const [value, setValue] = useState(method.ttnPdfUrl ?? '');
  const save = useMutation({
    mutationFn: () => dictionariesApi.setDeliveryPdfUrl(method.id, value.trim() || null),
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: qk.dictionaries.delivery }),
    meta: { successMessage: `Ссылка для «${method.name}» сохранена`, silentError: true }
  });
  const dirty = value.trim() !== (method.ttnPdfUrl ?? '');
  return (
    <Table.Tr>
      <Table.Td>
        <Stack gap={0}>
          <Text size="sm" fw={500}>
            {method.name}
          </Text>
          <Text size="xs" c="dimmed">
            ID {method.crmId}
          </Text>
        </Stack>
      </Table.Td>
      <Table.Td>
        <Group gap="xs" wrap="nowrap" align="flex-start">
          <TextInput
            style={{ flex: 1 }}
            size="sm"
            placeholder="По умолчанию; формат: {base}/…/{ttn}"
            value={value}
            onChange={e => {
              setValue(e.currentTarget.value);
              save.reset();
            }}
            error={save.isError ? (urlError(save.error) ?? 'Не сохранено') : undefined}
            disabled={readOnly}
            aria-label={`Ссылка на PDF ТТН для «${method.name}»`}
          />
          {!readOnly && (
            <Tooltip label="Сохранить">
              <ActionIcon
                size={36}
                variant="light"
                disabled={!dirty}
                loading={save.isPending}
                onClick={() => save.mutate()}
                aria-label={`Сохранить ссылку для «${method.name}»`}
              >
                <IconCheck size={18} />
              </ActionIcon>
            </Tooltip>
          )}
        </Group>
      </Table.Td>
    </Table.Tr>
  );
}
