import {
  Alert,
  Button,
  Chip,
  Group,
  NumberInput,
  SegmentedControl,
  SimpleGrid,
  Skeleton,
  Stack,
  Text,
  TextInput,
  Textarea
} from '@mantine/core';
import { DateInput } from '@mantine/dates';
import { useForm } from '@mantine/form';
import { modals } from '@mantine/modals';
import { IconAlertTriangle, IconInfoCircle, IconSend } from '@tabler/icons-react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';

import { qk } from '@/api/query-keys';
import { blackboxApi } from '@/api/services';
import type { BlackboxReportDraft, BlackboxReportDto, TrackType } from '@/api/types';
import { QueryError } from '@/components/ui';
import { dayjs, formatDateTime } from '@/lib/format';

/** Готовые комментарии: BlackBox читают продавцы по всей Украине, поэтому по-украински */
const QUICK_COMMENTS = [
  'Не забрав посилку з накладеним платежем',
  'Відмовився при отриманні',
  'Не виходить на звʼязок'
];

/** Отзыв из задания: поля заполняются из заказа */
export function FromOrder({ orderId }: { orderId: number }) {
  const draft = useQuery({
    queryKey: qk.blackbox.draft(orderId),
    queryFn: () => blackboxApi.reportDraft(orderId),
    staleTime: 0
  });
  if (draft.isPending) return <Skeleton h={360} />;
  if (draft.isError) return <QueryError error={draft.error} onRetry={() => void draft.refetch()} />;
  return <ReportForm draft={draft.data} />;
}

interface Values {
  phone: string;
  ttn: string;
  lastName: string;
  firstName: string;
  typeTrack: string;
  city: string;
  date: string | null;
  cost: number | string;
  comment: string;
}

/** Форма отзыва: пустая (из вкладки BlackBox) или с черновиком из заказа */
export function ReportForm({ draft }: { draft?: BlackboxReportDraft }) {
  const queryClient = useQueryClient();
  const form = useForm<Values>({
    initialValues: {
      phone: draft?.phone ?? '',
      ttn: draft?.ttn ?? '',
      lastName: draft?.lastName ?? '',
      firstName: draft?.firstName ?? '',
      typeTrack: String(draft?.typeTrack ?? 1),
      city: draft?.city ?? '',
      // DD.MM.YYYY -> YYYY-MM-DD для DateInput
      date: draft?.date ? draft.date.split('.').reverse().join('-') : null,
      cost: '',
      comment: draft?.comment ?? ''
    },
    validate: {
      phone: v => (v.replace(/\D/g, '').length >= 9 ? null : 'Номер телефона: 050 123 45 67'),
      ttn: v => (/^[0-9 ]{6,30}$/.test(v.trim()) ? null : 'Номер ТТН - только цифры'),
      lastName: v => (v.trim() ? null : 'Укажите фамилию')
    }
  });

  const send = useMutation({
    mutationFn: (dto: BlackboxReportDto) => blackboxApi.sendReport(dto),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['blackbox'] });
      if (draft) void queryClient.invalidateQueries({ queryKey: qk.orders.detail(draft.orderId) });
      modals.closeAll();
    },
    meta: { successMessage: 'Отзыв добавлен в BlackBox', silentError: true }
  });

  // Подтверждение - внутри этой же формы: второе окно Mantine размонтировало бы форму (терялись бы поля и ошибка)
  const [confirming, setConfirming] = useState<Values | null>(null);

  const doSend = (v: Values) =>
    send.mutate(
      {
        orderId: draft?.orderId ?? null,
        phone: v.phone.trim(),
        ttn: v.ttn.replace(/\s/g, ''),
        lastName: v.lastName.trim(),
        firstName: v.firstName.trim() || null,
        typeTrack: Number(v.typeTrack) as TrackType,
        city: v.city.trim() || null,
        date: v.date ? dayjs(v.date).format('DD.MM.YYYY') : null,
        cost: v.cost === '' ? null : Number(v.cost),
        comment: v.comment.trim() || null
      },
      { onSettled: () => setConfirming(null) }
    );

  const sent = draft?.reports ?? [];

  return (
    <form onSubmit={form.onSubmit(v => setConfirming(v))}>
      <Stack gap="sm">
        {sent.length > 0 && (
          <Alert
            color="teal"
            variant="light"
            icon={<IconInfoCircle size={18} />}
            title="По этому заказу отзыв уже отправлен"
          >
            {sent.map(r => (
              <Text key={r.id} size="sm">
                ТТН {r.ttn} - {r.createdBy.replace(/^user:/, '')}, {formatDateTime(r.createdAt)}
              </Text>
            ))}
          </Alert>
        )}
        {draft?.providerWarning && (
          <Alert color="yellow" variant="light" icon={<IconAlertTriangle size={18} />}>
            {draft.providerWarning}. Если накладная всё же Новой пошты или Delivery - выберите службу ниже.
          </Alert>
        )}
        <Text size="sm" c="dimmed">
          BlackBox сам проверит накладную по номеру: принимаются возвраты, которые покупатель не забрал.
        </Text>
        <SimpleGrid cols={{ base: 1, sm: 2 }} spacing="sm">
          <TextInput label="Телефон" withAsterisk placeholder="050 123 45 67" {...form.getInputProps('phone')} />
          <TextInput label="Номер ТТН" withAsterisk placeholder="20450105149014" {...form.getInputProps('ttn')} />
          <TextInput label="Фамилия" withAsterisk {...form.getInputProps('lastName')} />
          <TextInput label="Имя" {...form.getInputProps('firstName')} />
        </SimpleGrid>
        <Stack gap={4}>
          <Text size="sm" fw={500}>
            Служба доставки <span style={{ color: 'var(--mantine-color-error)' }}>*</span>
          </Text>
          <SegmentedControl
            data={[
              { value: '1', label: 'Нова пошта' },
              { value: '4', label: 'Delivery' }
            ]}
            {...form.getInputProps('typeTrack')}
          />
        </Stack>
        <SimpleGrid cols={{ base: 1, sm: 3 }} spacing="sm">
          <TextInput label="Город" {...form.getInputProps('city')} />
          <DateInput
            label="Дата отправки"
            valueFormat="DD.MM.YYYY"
            maxDate={new Date()}
            clearable
            {...form.getInputProps('date')}
          />
          <NumberInput
            label="Убытки, грн"
            description="доставка и возврат"
            min={0}
            step={10}
            thousandSeparator=" "
            {...form.getInputProps('cost')}
          />
        </SimpleGrid>
        <Textarea label="Комментарий" autosize minRows={2} maxLength={500} {...form.getInputProps('comment')} />
        <Group gap={6}>
          {QUICK_COMMENTS.map(c => (
            <Chip key={c} size="xs" checked={false} onClick={() => form.setFieldValue('comment', c)}>
              {c}
            </Chip>
          ))}
        </Group>
        {send.isError && <QueryError mt="xs" title="BlackBox не принял отзыв" error={send.error} />}
        {confirming ? (
          <Alert color="red" variant="light" icon={<IconAlertTriangle size={18} />} title="Отправить отзыв в BlackBox?">
            <Text size="sm">
              Покупатель с номером {confirming.phone} попадёт в общую базу BlackBox, её видят продавцы по всей Украине.
              Удалить отзыв из панели нельзя - только через поддержку BlackBox.
            </Text>
            <Group justify="flex-end" mt="sm">
              <Button variant="default" size="xs" onClick={() => setConfirming(null)} disabled={send.isPending}>
                Назад
              </Button>
              <Button
                color="red"
                size="xs"
                leftSection={<IconSend size={14} />}
                loading={send.isPending}
                onClick={() => doSend(confirming)}
              >
                Да, отправить
              </Button>
            </Group>
          </Alert>
        ) : (
          <Group justify="flex-end" mt="xs">
            <Button variant="default" onClick={() => modals.closeAll()}>
              Отмена
            </Button>
            <Button type="submit" color="red" leftSection={<IconSend size={16} />}>
              Отправить в BlackBox
            </Button>
          </Group>
        )}
      </Stack>
    </form>
  );
}
