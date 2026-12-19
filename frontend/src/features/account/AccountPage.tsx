import { Badge, Card, Grid, Group, SimpleGrid, Stack, Tabs, Text, Title } from '@mantine/core';
import { IconBrandTelegram, IconShieldLock, IconUserCircle } from '@tabler/icons-react';
import { useSearchParams } from 'react-router';

import { EnumBadge, InfoGrid, PageHeader } from '@/components/ui';
import { useCurrentUser } from '@/features/auth/auth-context';
import { formatDateTime } from '@/lib/format';
import { ROLE } from '@/lib/labels';

import { ChangePasswordCard } from './ChangePasswordCard';
import { SessionsCard } from './SessionsCard';
import { TelegramCard } from './TelegramCard';
import { TwoFactorCard } from './TwoFactorCard';

const TABS = ['profile', 'security', 'telegram'] as const;
type Tab = (typeof TABS)[number];

export default function AccountPage() {
  const user = useCurrentUser();
  const [params, setParams] = useSearchParams();
  const tab: Tab = TABS.includes(params.get('tab') as Tab) ? (params.get('tab') as Tab) : 'profile';

  return (
    <>
      <PageHeader
        title="Мой кабинет"
        description="Профиль, пароль, двухфакторная защита и Telegram"
        icon={IconUserCircle}
      />
      <Tabs value={tab} onChange={v => setParams(v && v !== 'profile' ? { tab: v } : {}, { replace: true })}>
        <Tabs.List mb="lg">
          <Tabs.Tab value="profile" leftSection={<IconUserCircle size={16} />}>
            Профиль
          </Tabs.Tab>
          <Tabs.Tab
            value="security"
            leftSection={<IconShieldLock size={16} />}
            rightSection={
              !user.twoFactorEnabled && (
                <Badge size="xs" color="orange" variant="filled">
                  !
                </Badge>
              )
            }
          >
            Безопасность
          </Tabs.Tab>
          <Tabs.Tab value="telegram" leftSection={<IconBrandTelegram size={16} />}>
            Telegram
          </Tabs.Tab>
        </Tabs.List>

        <Tabs.Panel value="profile">
          <Grid gap="lg">
            <Grid.Col span={{ base: 12, md: 5 }}>
              <Card>
                <Title order={3} mb="md">
                  Профиль
                </Title>
                <InfoGrid
                  cols={1}
                  items={[
                    { label: 'Логин', value: user.username },
                    { label: 'Email', value: user.email },
                    { label: 'Роль', value: <EnumBadge value={user.role} map={ROLE} /> },
                    {
                      label: 'Двухфакторная защита',
                      value: user.twoFactorEnabled ? (
                        <Badge color="teal">включена</Badge>
                      ) : (
                        <Group gap={6}>
                          <Badge color="orange">выключена</Badge>
                          <Text size="xs" c="dimmed">
                            включите во вкладке «Безопасность»
                          </Text>
                        </Group>
                      )
                    },
                    { label: 'Последний вход', value: formatDateTime(user.lastLoginAt) },
                    { label: 'Аккаунт создан', value: formatDateTime(user.createdAt) }
                  ]}
                />
              </Card>
            </Grid.Col>
            <Grid.Col span={{ base: 12, md: 7 }}>
              <ChangePasswordCard />
            </Grid.Col>
          </Grid>
        </Tabs.Panel>

        <Tabs.Panel value="security">
          <Stack gap="lg">
            <TwoFactorCard />
            <SessionsCard />
          </Stack>
        </Tabs.Panel>

        <Tabs.Panel value="telegram">
          <SimpleGrid cols={{ base: 1, lg: 2 }}>
            <TelegramCard />
          </SimpleGrid>
        </Tabs.Panel>
      </Tabs>
    </>
  );
}
