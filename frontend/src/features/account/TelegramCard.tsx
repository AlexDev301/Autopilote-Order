import { Alert, Badge, Button, Card, Code, Group, Paper, Stack, Text, ThemeIcon, Title } from '@mantine/core';
import { modals } from '@mantine/modals';
import { IconBrandTelegram, IconExternalLink, IconLinkOff } from '@tabler/icons-react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { QRCodeSVG } from 'qrcode.react';

import { qk } from '@/api/query-keys';
import { telegramApi } from '@/api/services';
import { CopyValue, EnumBadge, QueryError } from '@/components/ui';
import { getHttpStatus } from '@/lib/errors';
import { formatDateTime, formatRelative } from '@/lib/format';
import { SEVERITY } from '@/lib/labels';

export function TelegramCard() {
  const queryClient = useQueryClient();
  const link = useQuery({ queryKey: qk.telegram.me, queryFn: telegramApi.me });
  const code = useMutation({ mutationFn: telegramApi.createLinkCode, meta: { silentError: true } });
  const unlink = useMutation({
    mutationFn: telegramApi.unlinkMe,
    onSuccess: () => queryClient.invalidateQueries({ queryKey: qk.telegram.me }),
    meta: { successMessage: 'Telegram отвязан' }
  });

  return (
    <Card>
      <Group gap="md" mb="md" wrap="nowrap">
        <ThemeIcon size={44} radius="md" color="cyan" variant="light">
          <IconBrandTelegram size={24} />
        </ThemeIcon>
        <div>
          <Title order={3}>Telegram-бот</Title>
          <Text size="sm" c="dimmed">
            Уведомления о сбоях и управление заданиями с телефона
          </Text>
        </div>
      </Group>

      {link.isError && <QueryError error={link.error} onRetry={() => void link.refetch()} />}

      {link.data ? (
        <Stack gap="sm">
          <Group gap="xs">
            <Badge color="teal">Привязан</Badge>
            <Text size="sm">{link.data.username ? `@${link.data.username}` : `ID ${link.data.telegramUserId}`}</Text>
          </Group>
          <Text size="sm" c="dimmed">
            С {formatDateTime(link.data.createdAt)} · активность {formatRelative(link.data.lastSeenAt)}
          </Text>
          <Group gap={6}>
            <Text size="sm">Уведомления:</Text>
            {link.data.notify ? (
              <>
                <Text size="sm">важность от</Text>
                <EnumBadge value={link.data.minSeverity} map={SEVERITY} />
              </>
            ) : (
              <Badge color="gray">выключены</Badge>
            )}
          </Group>
          <Text size="xs" c="dimmed">
            Порог уведомлений меняется в самом боте: команда /settings
          </Text>
          <Group>
            <Button
              variant="light"
              color="red"
              leftSection={<IconLinkOff size={16} />}
              loading={unlink.isPending}
              onClick={() =>
                modals.openConfirmModal({
                  title: 'Отвязать Telegram?',
                  children: <Text size="sm">Бот перестанет присылать уведомления и принимать команды.</Text>,
                  labels: { confirm: 'Отвязать', cancel: 'Отмена' },
                  confirmProps: { color: 'red' },
                  onConfirm: () => unlink.mutate()
                })
              }
            >
              Отвязать
            </Button>
          </Group>
        </Stack>
      ) : (
        link.isSuccess && (
          <Stack gap="sm">
            {code.isError && (
              <Alert color={getHttpStatus(code.error) === 503 ? 'yellow' : 'red'} variant="light">
                {getHttpStatus(code.error) === 503
                  ? 'Бот не настроен на сервере (нет TELEGRAM_BOT_TOKEN).'
                  : 'Не удалось получить код. Попробуйте ещё раз.'}
              </Alert>
            )}
            {!code.data ? (
              <>
                <Text size="sm">Получите одноразовый код и отправьте его боту - аккаунт привяжется автоматически.</Text>
                <Group>
                  <Button
                    color="cyan"
                    leftSection={<IconBrandTelegram size={16} />}
                    onClick={() => code.mutate()}
                    loading={code.isPending}
                  >
                    Привязать Telegram
                  </Button>
                </Group>
              </>
            ) : (
              <Group align="flex-start" gap="lg" wrap="wrap">
                {code.data.deepLink && (
                  <Paper p="sm" bg="white" withBorder radius="md">
                    <QRCodeSVG value={code.data.deepLink} size={140} marginSize={0} />
                  </Paper>
                )}
                <Stack gap="xs" style={{ flex: 1, minWidth: 220 }}>
                  {code.data.deepLink ? (
                    <>
                      <Text size="sm">Откройте ссылку или отсканируйте QR телефоном:</Text>
                      <Button
                        component="a"
                        href={code.data.deepLink}
                        target="_blank"
                        rel="noreferrer"
                        color="cyan"
                        rightSection={<IconExternalLink size={14} />}
                      >
                        Открыть бота
                      </Button>
                      <Text size="xs" c="dimmed">
                        или отправьте боту команду:
                      </Text>
                    </>
                  ) : (
                    <Text size="sm">Отправьте боту команду:</Text>
                  )}
                  <Code>
                    <CopyValue value={code.data.command} />
                  </Code>
                  <Text size="xs" c="dimmed">
                    Код действует до {formatDateTime(code.data.expiresAt)}. После привязки обновите страницу.
                  </Text>
                  <Group>
                    <Button size="xs" variant="subtle" onClick={() => void link.refetch()}>
                      Я отправил - проверить
                    </Button>
                  </Group>
                </Stack>
              </Group>
            )}
          </Stack>
        )
      )}
    </Card>
  );
}
