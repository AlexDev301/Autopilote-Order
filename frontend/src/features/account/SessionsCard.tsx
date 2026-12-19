import { Button, Card, Group, Stack, Text, ThemeIcon, Title } from '@mantine/core';
import { modals } from '@mantine/modals';
import { IconDeviceDesktop, IconDeviceMobile, IconLogout } from '@tabler/icons-react';
import { useMutation, useQuery } from '@tanstack/react-query';

import { qk } from '@/api/query-keys';
import { authApi } from '@/api/services';
import type { UserSession } from '@/api/types';
import { QueryError } from '@/components/ui';
import { useAuth } from '@/features/auth/auth-context';
import { formatDateTime, formatRelative } from '@/lib/format';

/** Грубое, но понятное описание устройства по User-Agent */
function describeAgent(ua: string | null): { label: string; mobile: boolean } {
  if (!ua) return { label: 'Неизвестное устройство', mobile: false };
  const mobile = /Mobile|Android|iPhone|iPad/i.test(ua);
  const browser = /Edg\//.test(ua)
    ? 'Edge'
    : /OPR\//.test(ua)
      ? 'Opera'
      : /Chrome\//.test(ua)
        ? 'Chrome'
        : /Firefox\//.test(ua)
          ? 'Firefox'
          : /Safari\//.test(ua)
            ? 'Safari'
            : null;
  const os = /Windows/.test(ua)
    ? 'Windows'
    : /Android/.test(ua)
      ? 'Android'
      : /iPhone|iPad|iOS/.test(ua)
        ? 'iOS'
        : /Mac OS X/.test(ua)
          ? 'macOS'
          : /Linux/.test(ua)
            ? 'Linux'
            : null;
  const label = [browser, os].filter(Boolean).join(' · ');
  return { label: label || ua.slice(0, 60), mobile };
}

export function SessionsCard() {
  const { dropSession } = useAuth();
  const sessions = useQuery({ queryKey: qk.auth.sessions, queryFn: authApi.sessions });
  const logoutAll = useMutation({
    mutationFn: authApi.logoutAll,
    onSuccess: dropSession,
    meta: { successMessage: 'Вы вышли на всех устройствах' }
  });

  const confirm = () =>
    modals.openConfirmModal({
      title: 'Выйти на всех устройствах?',
      children: <Text size="sm">Все сессии, включая текущую, будут завершены. Потребуется войти заново.</Text>,
      labels: { confirm: 'Выйти везде', cancel: 'Отмена' },
      confirmProps: { color: 'red' },
      onConfirm: () => logoutAll.mutate()
    });

  return (
    <Card>
      <Group justify="space-between" mb="md">
        <div>
          <Title order={3}>Активные сессии</Title>
          <Text size="sm" c="dimmed">
            Где выполнен вход. Незнакомое устройство - выйдите везде и смените пароль
          </Text>
        </div>
        <Button
          variant="light"
          color="red"
          leftSection={<IconLogout size={16} />}
          onClick={confirm}
          loading={logoutAll.isPending}
        >
          Выйти везде
        </Button>
      </Group>
      {sessions.isError && <QueryError error={sessions.error} onRetry={() => void sessions.refetch()} />}
      <Stack gap="sm">
        {sessions.data?.map((s: UserSession) => {
          const agent = describeAgent(s.userAgent);
          return (
            <Group key={s.id} gap="md" wrap="nowrap">
              <ThemeIcon variant="light" color="gray" size={38} radius="md">
                {agent.mobile ? <IconDeviceMobile size={20} /> : <IconDeviceDesktop size={20} />}
              </ThemeIcon>
              <div style={{ minWidth: 0 }}>
                <Text size="sm" fw={500} truncate>
                  {agent.label}
                </Text>
                <Text size="xs" c="dimmed">
                  {s.ip ?? 'IP неизвестен'} · вход {formatRelative(s.createdAt)} · действует до{' '}
                  {formatDateTime(s.expiresAt)}
                </Text>
              </div>
            </Group>
          );
        })}
      </Stack>
    </Card>
  );
}
