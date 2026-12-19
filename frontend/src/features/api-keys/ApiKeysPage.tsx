import {
  ActionIcon,
  Alert,
  Badge,
  Button,
  Card,
  Checkbox,
  Code,
  CopyButton,
  Group,
  Menu,
  NumberInput,
  ScrollArea,
  Stack,
  Switch,
  TagsInput,
  Text,
  Textarea,
  TextInput,
  Tooltip
} from '@mantine/core';
import { useForm } from '@mantine/form';
import { modals } from '@mantine/modals';
import {
  IconAlertTriangle,
  IconApi,
  IconBan,
  IconCheck,
  IconCopy,
  IconDots,
  IconPencil,
  IconPlus,
  IconRefresh
} from '@tabler/icons-react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { DataTable } from 'mantine-datatable';
import { useState } from 'react';

import { qk } from '@/api/query-keys';
import { apiKeysApi } from '@/api/services';
import type { ApiKey, ApiKeyWithSecret, CreateApiKeyDto } from '@/api/types';
import { PageHeader, QueryError } from '@/components/ui';
import { getFieldErrors } from '@/lib/errors';
import { dayjs, formatDate, formatRelative } from '@/lib/format';

/** Состояние ключа одной меткой: отозван / истёк / выключен / активен */
function keyState(k: ApiKey): { label: string; color: string } {
  if (k.revokedAt) return { label: 'Отозван', color: 'gray' };
  if (k.expiresAt && dayjs(k.expiresAt).isBefore(dayjs())) return { label: 'Истёк', color: 'orange' };
  if (!k.isActive) return { label: 'Выключен', color: 'yellow' };
  return { label: 'Активен', color: 'teal' };
}

export default function ApiKeysPage() {
  const queryClient = useQueryClient();
  const [includeRevoked, setIncludeRevoked] = useState(false);
  const keys = useQuery({ queryKey: qk.apiKeys.list(includeRevoked), queryFn: () => apiKeysApi.list(includeRevoked) });

  const invalidate = () => queryClient.invalidateQueries({ queryKey: qk.apiKeys.all });
  const regenerate = useMutation({
    mutationFn: apiKeysApi.regenerate,
    onSuccess: k => {
      void invalidate();
      showSecret(k);
    }
  });
  const revoke = useMutation({
    mutationFn: apiKeysApi.revoke,
    onSuccess: invalidate,
    meta: { successMessage: 'Ключ отозван' }
  });
  const toggle = useMutation({
    mutationFn: (k: ApiKey) => apiKeysApi.update(k.id, { isActive: !k.isActive }),
    onSuccess: invalidate
  });

  const confirmRegenerate = (k: ApiKey) =>
    modals.openConfirmModal({
      title: 'Перевыпустить ключ?',
      children: (
        <Text size="sm">
          Старый ключ «{k.name}» ({k.prefix}…) перестанет работать сразу. Новый нужно будет вписать в исполнитель.
        </Text>
      ),
      labels: { confirm: 'Перевыпустить', cancel: 'Отмена' },
      confirmProps: { color: 'orange' },
      onConfirm: () => regenerate.mutate(k.id)
    });

  const confirmRevoke = (k: ApiKey) =>
    modals.openConfirmModal({
      title: 'Отозвать ключ?',
      children: <Text size="sm">Ключ «{k.name}» перестанет работать навсегда. Это действие нельзя отменить.</Text>,
      labels: { confirm: 'Отозвать', cancel: 'Отмена' },
      confirmProps: { color: 'red' },
      onConfirm: () => revoke.mutate(k.id)
    });

  return (
    <>
      <PageHeader
        title="API-ключи"
        description="Доступ для исполнителя и интеграций. Ключ показывается один раз - при создании"
        icon={IconApi}
        actions={
          <Button leftSection={<IconPlus size={16} />} onClick={() => openKeyForm()}>
            Новый ключ
          </Button>
        }
      />
      <Switch
        mb="md"
        label="Показывать отозванные"
        checked={includeRevoked}
        onChange={e => setIncludeRevoked(e.currentTarget.checked)}
      />
      {keys.isError ? (
        <QueryError error={keys.error} onRetry={() => void keys.refetch()} />
      ) : (
        <Card p={0}>
          <DataTable<ApiKey>
            minHeight={200}
            horizontalSpacing="md"
            verticalSpacing="sm"
            records={keys.data ?? []}
            fetching={keys.isFetching}
            noRecordsText="Ключей нет"
            columns={[
              {
                accessor: 'name',
                title: 'Ключ',
                render: k => (
                  <div>
                    <Text size="sm" fw={600}>
                      {k.name}
                    </Text>
                    <Text size="xs" c="dimmed" ff="monospace">
                      {k.prefix}…
                    </Text>
                  </div>
                )
              },
              {
                accessor: 'scopes',
                title: 'Права',
                render: k => (
                  <Group gap={4} maw={360}>
                    {k.scopes.slice(0, 4).map(s => (
                      <Badge key={s} size="xs" variant="outline" color="gray" tt="none">
                        {s}
                      </Badge>
                    ))}
                    {k.scopes.length > 4 && (
                      <Tooltip label={k.scopes.slice(4).join(', ')} multiline maw={300}>
                        <Badge size="xs" variant="light">
                          +{k.scopes.length - 4}
                        </Badge>
                      </Tooltip>
                    )}
                  </Group>
                )
              },
              {
                accessor: 'restrictions',
                title: 'Ограничения',
                render: k => (
                  <Text size="xs" c="dimmed">
                    {k.allowedIps.length ? `IP: ${k.allowedIps.join(', ')}` : 'любой IP'}
                    <br />
                    {k.rateLimitPerMinute ? `${k.rateLimitPerMinute} запр./мин` : 'лимит по умолчанию'}
                    {k.expiresAt && ` · до ${formatDate(k.expiresAt)}`}
                  </Text>
                )
              },
              {
                accessor: 'lastUsedAt',
                title: 'Использован',
                render: k => (
                  <Text size="sm" c="dimmed">
                    {k.lastUsedAt
                      ? `${formatRelative(k.lastUsedAt)}${k.lastUsedIp ? ` · ${k.lastUsedIp}` : ''}`
                      : 'ни разу'}
                  </Text>
                )
              },
              {
                accessor: 'state',
                title: 'Статус',
                render: k => {
                  const s = keyState(k);
                  return <Badge color={s.color}>{s.label}</Badge>;
                }
              },
              {
                accessor: 'actions',
                title: '',
                textAlign: 'right',
                render: k =>
                  !k.revokedAt && (
                    <Menu position="bottom-end">
                      <Menu.Target>
                        <ActionIcon aria-label="Действия">
                          <IconDots size={18} />
                        </ActionIcon>
                      </Menu.Target>
                      <Menu.Dropdown>
                        <Menu.Item leftSection={<IconPencil size={16} />} onClick={() => openKeyForm(k)}>
                          Изменить
                        </Menu.Item>
                        <Menu.Item onClick={() => toggle.mutate(k)}>{k.isActive ? 'Выключить' : 'Включить'}</Menu.Item>
                        <Menu.Item leftSection={<IconRefresh size={16} />} onClick={() => confirmRegenerate(k)}>
                          Перевыпустить
                        </Menu.Item>
                        <Menu.Divider />
                        <Menu.Item color="red" leftSection={<IconBan size={16} />} onClick={() => confirmRevoke(k)}>
                          Отозвать
                        </Menu.Item>
                      </Menu.Dropdown>
                    </Menu>
                  )
              }
            ]}
          />
        </Card>
      )}
    </>
  );
}

const hasSecret = (k: ApiKey | ApiKeyWithSecret): k is ApiKeyWithSecret =>
  typeof (k as ApiKeyWithSecret).key === 'string';

// ── Показ секрета один раз ─────────────────────────────────────────────────
function showSecret(k: ApiKeyWithSecret) {
  modals.open({
    title: 'Ключ создан',
    size: 'lg',
    closeOnClickOutside: false,
    children: (
      <Stack gap="md">
        <Alert color="orange" variant="light" icon={<IconAlertTriangle size={18} />}>
          Скопируйте ключ сейчас - сервер хранит только его хэш и показать ещё раз не сможет.
        </Alert>
        <Code block style={{ wordBreak: 'break-all', whiteSpace: 'pre-wrap', fontSize: 14 }}>
          {k.key}
        </Code>
        <Group justify="space-between">
          <Text size="sm" c="dimmed">
            Передавайте в заголовке <code>X-API-Key</code>
          </Text>
          <CopyButton value={k.key}>
            {({ copied, copy }) => (
              <Button
                color={copied ? 'teal' : undefined}
                leftSection={copied ? <IconCheck size={16} /> : <IconCopy size={16} />}
                onClick={copy}
              >
                {copied ? 'Скопировано' : 'Скопировать ключ'}
              </Button>
            )}
          </CopyButton>
        </Group>
      </Stack>
    )
  });
}

// ── Создание и редактирование ──────────────────────────────────────────────
function openKeyForm(apiKey?: ApiKey) {
  const id = modals.open({
    title: apiKey ? `Ключ «${apiKey.name}»` : 'Новый API-ключ',
    size: 'lg',
    children: <KeyForm apiKey={apiKey} onClose={() => modals.close(id)} />
  });
}

interface KeyFormValues {
  name: string;
  description: string;
  scopes: string[];
  allowedIps: string[];
  rateLimitPerMinute: number | '';
  expiresInDays: number | '';
}

function KeyForm({ apiKey, onClose }: { apiKey?: ApiKey; onClose: () => void }) {
  const queryClient = useQueryClient();
  const scopes = useQuery({ queryKey: qk.apiKeys.scopes, queryFn: apiKeysApi.scopes, staleTime: Infinity });
  const form = useForm<KeyFormValues>({
    initialValues: {
      name: apiKey?.name ?? '',
      description: apiKey?.description ?? '',
      scopes: apiKey?.scopes ?? [],
      allowedIps: apiKey?.allowedIps ?? [],
      rateLimitPerMinute: apiKey?.rateLimitPerMinute ?? '',
      expiresInDays: ''
    },
    validate: {
      name: v => (v.trim().length < 3 ? 'Минимум 3 символа' : null)
    }
  });

  const save = useMutation({
    mutationFn: async (v: KeyFormValues): Promise<ApiKey | ApiKeyWithSecret> => {
      const common = {
        name: v.name.trim(),
        allowedIps: v.allowedIps,
        rateLimitPerMinute: v.rateLimitPerMinute === '' ? null : v.rateLimitPerMinute
      };
      if (apiKey) {
        return apiKeysApi.update(apiKey.id, {
          ...common,
          description: v.description.trim() || null,
          ...(v.scopes.length ? { scopes: v.scopes } : {})
        });
      }
      const dto: CreateApiKeyDto = {
        ...common,
        ...(v.description.trim() ? { description: v.description.trim() } : {}),
        // Пусто - сервер выдаст стандартный набор прав для исполнителя
        ...(v.scopes.length ? { scopes: v.scopes } : {}),
        ...(v.expiresInDays !== '' ? { expiresInDays: v.expiresInDays } : {})
      };
      return apiKeysApi.create(dto);
    },
    onSuccess: result => {
      void queryClient.invalidateQueries({ queryKey: qk.apiKeys.all });
      onClose();
      if (hasSecret(result)) showSecret(result);
    },
    onError: e => form.setErrors(getFieldErrors(e)),
    meta: apiKey ? { successMessage: 'Ключ сохранён' } : {}
  });

  return (
    <form onSubmit={form.onSubmit(v => save.mutate(v))}>
      <Stack gap="sm">
        <TextInput
          label="Название"
          placeholder="Исполнитель - основной ПК"
          withAsterisk
          data-autofocus
          {...form.getInputProps('name')}
        />
        <Textarea label="Описание" autosize minRows={1} {...form.getInputProps('description')} />
        <div>
          <Text size="sm" fw={500}>
            Права (scopes)
          </Text>
          <Text size="xs" c="dimmed" mb={6}>
            {apiKey ? 'Отмеченные права заменят текущие' : 'Ничего не отмечено - стандартный набор для исполнителя'}
          </Text>
          <ScrollArea.Autosize mah={240} type="auto">
            <Checkbox.Group {...form.getInputProps('scopes')}>
              <Stack gap={6}>
                {scopes.data?.map(s => (
                  <Checkbox
                    key={s.scope}
                    value={s.scope}
                    label={<code>{s.scope}</code>}
                    description={s.description}
                    color={s.scope === '*' ? 'red' : undefined}
                  />
                ))}
              </Stack>
            </Checkbox.Group>
          </ScrollArea.Autosize>
        </div>
        <TagsInput
          label="Разрешённые IP"
          description="IP или подсеть CIDR (10.0.0.0/8). Пусто - с любого IP. Enter - добавить"
          {...form.getInputProps('allowedIps')}
        />
        <Group grow align="flex-start">
          <NumberInput
            label="Лимит запросов в минуту"
            placeholder="по умолчанию"
            min={1}
            max={10_000}
            allowDecimal={false}
            {...form.getInputProps('rateLimitPerMinute')}
          />
          {!apiKey && (
            <NumberInput
              label="Срок действия, дней"
              placeholder="бессрочно"
              min={1}
              max={3650}
              allowDecimal={false}
              {...form.getInputProps('expiresInDays')}
            />
          )}
        </Group>
        <Group justify="flex-end" mt="sm">
          <Button variant="default" onClick={onClose}>
            Отмена
          </Button>
          <Button type="submit" loading={save.isPending}>
            {apiKey ? 'Сохранить' : 'Создать ключ'}
          </Button>
        </Group>
      </Stack>
    </form>
  );
}
