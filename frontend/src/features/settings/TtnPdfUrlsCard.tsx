import {
  ActionIcon,
  Alert,
  Card,
  Code,
  Group,
  Skeleton,
  Stack,
  Table,
  Text,
  TextInput,
  Title,
  Tooltip
} from '@mantine/core';
import { IconCheck, IconFileTypePdf, IconInfoCircle } from '@tabler/icons-react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { AxiosError } from 'axios';
import { useState } from 'react';

import { qk } from '@/api/query-keys';
import { dictionariesApi } from '@/api/services';
import type { DictionaryItem } from '@/api/types';
import { QueryError } from '@/components/ui';

/** Ошибки полей ttnPdfUrl / ttnPdfCode из ответа сервера (400) */
function fieldErrors(e: unknown): { url?: string; code?: string; other?: string } {
  if (!(e instanceof AxiosError)) return { other: 'Не сохранено' };
  const body = (e.response?.data as { errors?: { body?: Record<string, string[]> } } | undefined)?.errors?.body;
  const url = body?.ttnPdfUrl?.[0];
  const code = body?.ttnPdfCode?.[0];
  return url || code ? { url, code } : { other: 'Не сохранено' };
}

/**
 * PDF ТТН по способам доставки. PDF скачивается, когда поставщику нужен файл нашей ТТН.
 * Общая ссылка (SALESDRIVE_TTN_PDF_URL) с {delivery_code}: у каждого способа - код страницы службы в SalesDrive
 * (nova-poshta, ukrposhta…). Для Новой почты без кода - nova-poshta. Своя полная ссылка способа - важнее кода.
 */
export function TtnPdfUrlsCard({
  template,
  npCode,
  readOnly
}: {
  template: string;
  npCode: string;
  readOnly: boolean;
}) {
  const delivery = useQuery({ queryKey: qk.dictionaries.delivery, queryFn: dictionariesApi.deliveryMethods });
  const withCode = template.includes('{delivery_code}');
  return (
    <Card>
      <Group gap="xs" mb={4}>
        <IconFileTypePdf size={20} />
        <Title order={3}>PDF ТТН по способам доставки</Title>
      </Group>
      <Text size="sm" c="dimmed" mb="xs">
        Откуда скачивать PDF нашей ТТН, если поставщику нужен файл. Общая ссылка: <Code>{template}</Code>
      </Text>
      <Text size="sm" c="dimmed" mb="md">
        <Code>{'{delivery_code}'}</Code> - код страницы службы доставки в SalesDrive (часть адреса, например{' '}
        <Code>ukrposhta</Code>). Для Новой почты без кода - <Code>{npCode}</Code>; у остальных без кода PDF не
        скачивается (файл загружают вручную). «Своя ссылка» - полная ссылка для способа (<Code>{'{base}'}</Code>,{' '}
        <Code>{'{ttn}'}</Code>), важнее кода.
      </Text>
      {!withCode && (
        <Alert variant="light" color="yellow" icon={<IconInfoCircle size={18} />} mb="md">
          В общей ссылке (SALESDRIVE_TTN_PDF_URL) нет <Code>{'{delivery_code}'}</Code>, поэтому коды страниц не
          применяются: общая ссылка работает только для Новой почты. Чтобы коды работали, задайте{' '}
          <Code>{'{base}/{delivery_code}/print-marking/{ttn}/1/?formId=1'}</Code> или оставьте переменную пустой.
        </Alert>
      )}
      {delivery.isPending && <Skeleton h={160} radius="md" />}
      {delivery.isError && <QueryError error={delivery.error} onRetry={() => void delivery.refetch()} />}
      {delivery.data && delivery.data.length === 0 && (
        <Alert variant="light" color="yellow" icon={<IconInfoCircle size={18} />}>
          Способов доставки нет: импортируйте справочники (SalesDrive CRM → Справочники).
        </Alert>
      )}
      {delivery.data && delivery.data.length > 0 && (
        <Table.ScrollContainer minWidth={760}>
          <Table verticalSpacing="xs" styles={{ td: { verticalAlign: 'top' } }}>
            <Table.Thead>
              <Table.Tr>
                <Table.Th w={220}>Способ доставки</Table.Th>
                <Table.Th w={200}>Код страницы</Table.Th>
                <Table.Th>Своя ссылка (необязательно)</Table.Th>
              </Table.Tr>
            </Table.Thead>
            <Table.Tbody>
              {delivery.data.map(m => (
                <PdfRow
                  key={`${m.id}:${m.ttnPdfCode ?? ''}:${m.ttnPdfUrl ?? ''}`}
                  method={m}
                  template={template}
                  withCode={withCode}
                  readOnly={readOnly}
                />
              ))}
            </Table.Tbody>
          </Table>
        </Table.ScrollContainer>
      )}
    </Card>
  );
}

function PdfRow({
  method,
  template,
  withCode,
  readOnly
}: {
  method: DictionaryItem;
  template: string;
  withCode: boolean;
  readOnly: boolean;
}) {
  const queryClient = useQueryClient();
  const [code, setCode] = useState(method.ttnPdfCode ?? '');
  const [url, setUrl] = useState(method.ttnPdfUrl ?? '');
  const save = useMutation({
    mutationFn: () =>
      dictionariesApi.setDeliveryPdf(method.id, { ttnPdfCode: code.trim() || null, ttnPdfUrl: url.trim() || null }),
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: qk.dictionaries.delivery }),
    meta: { successMessage: `PDF ТТН для «${method.name}» сохранено`, silentError: true }
  });
  const dirty = code.trim() !== (method.ttnPdfCode ?? '') || url.trim() !== (method.ttnPdfUrl ?? '');
  const errors = save.isError ? fieldErrors(save.error) : {};
  // Итоговая ссылка для этого способа (как её соберёт сервис)
  const effective = url.trim()
    ? url.trim()
    : withCode && code.trim()
      ? template.replace('{delivery_code}', code.trim())
      : null;
  const reset = () => save.reset();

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
        <TextInput
          size="sm"
          placeholder="Код страницы"
          value={code}
          onChange={e => {
            setCode(e.currentTarget.value);
            reset();
          }}
          error={errors.code}
          disabled={readOnly}
          aria-label={`Код страницы для «${method.name}»`}
        />
      </Table.Td>
      <Table.Td>
        <Stack gap={4}>
          <Group gap="xs" wrap="nowrap" align="flex-start">
            <TextInput
              style={{ flex: 1 }}
              size="sm"
              placeholder="Пусто - общая ссылка с кодом страницы"
              value={url}
              onChange={e => {
                setUrl(e.currentTarget.value);
                reset();
              }}
              error={errors.url ?? errors.other}
              disabled={readOnly}
              aria-label={`Своя ссылка на PDF ТТН для «${method.name}»`}
            />
            {!readOnly && (
              <Tooltip label="Сохранить">
                <ActionIcon
                  size={36}
                  variant="light"
                  disabled={!dirty}
                  loading={save.isPending}
                  onClick={() => save.mutate()}
                  aria-label={`Сохранить PDF ТТН для «${method.name}»`}
                >
                  <IconCheck size={18} />
                </ActionIcon>
              </Tooltip>
            )}
          </Group>
          {effective && (
            <Text size="xs" c="dimmed" ff="monospace" style={{ wordBreak: 'break-all' }}>
              {effective}
            </Text>
          )}
        </Stack>
      </Table.Td>
    </Table.Tr>
  );
}
