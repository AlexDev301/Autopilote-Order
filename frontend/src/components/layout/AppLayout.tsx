import {
  ActionIcon,
  AppShell,
  Avatar,
  Badge,
  Box,
  Burger,
  Group,
  Menu,
  NavLink,
  ScrollArea,
  Stack,
  Text,
  Tooltip,
  UnstyledButton,
  useComputedColorScheme,
  useMantineColorScheme,
  useMantineTheme
} from '@mantine/core';
import { useDisclosure } from '@mantine/hooks';
import { IconChevronDown, IconKey, IconLogout, IconMoon, IconSun, IconUserCircle } from '@tabler/icons-react';
import { useQuery } from '@tanstack/react-query';
import { Suspense } from 'react';
import { NavLink as RouterNavLink, Outlet, useLocation, useNavigate } from 'react-router';

import { qk } from '@/api/query-keys';
import { ordersApi, ticketsApi } from '@/api/services';
import { FullscreenLoader } from '@/features/auth/guards';
import { useAuth, useCurrentUser } from '@/features/auth/auth-context';
import { ROLE } from '@/lib/labels';

import { Logo } from './Logo';
import { NAV_SECTIONS } from './nav';
import classes from './AppLayout.module.css';

export function AppLayout() {
  const theme = useMantineTheme();
  const [opened, { toggle, close }] = useDisclosure();

  return (
    <AppShell
      header={{ height: 60 }}
      navbar={{ width: theme.other.navbarWidth as number, breakpoint: 'sm', collapsed: { mobile: !opened } }}
      padding={{ base: 'md', md: 'xl' }}
    >
      <AppShell.Header className={classes.header}>
        <Group h="100%" px="md" justify="space-between" wrap="nowrap">
          <Group gap="sm" wrap="nowrap">
            <Burger opened={opened} onClick={toggle} hiddenFrom="sm" size="sm" aria-label="Меню" />
            <Logo />
          </Group>
          <Group gap="xs" wrap="nowrap">
            <ColorSchemeToggle />
            <UserMenu />
          </Group>
        </Group>
      </AppShell.Header>

      <AppShell.Navbar className={classes.navbar}>
        <ScrollArea p="sm" type="never">
          {/* На мобильных меню закрывается после перехода */}
          <Navigation onNavigate={close} />
        </ScrollArea>
      </AppShell.Navbar>

      <AppShell.Main className={classes.main}>
        <Box maw={1440} mx="auto">
          {/* Страницы грузятся лениво: пока загружается чанк - индикатор внутри макета */}
          <Suspense fallback={<FullscreenLoader />}>
            <Outlet />
          </Suspense>
        </Box>
      </AppShell.Main>
    </AppShell>
  );
}

function Navigation({ onNavigate }: { onNavigate: () => void }) {
  const { hasRole } = useAuth();
  const location = useLocation();
  // Счётчик открытых тикетов в меню - оператор сразу видит, что требует внимания
  const openTickets = useQuery({
    queryKey: qk.tickets.list({ status: 'OPEN', limit: 1 }),
    queryFn: () => ticketsApi.list({ status: 'OPEN', limit: 1 }),
    refetchInterval: 60_000,
    select: d => d.total
  });
  // Задания, где товар есть на нашем складе и нужно решение оператора
  const awaiting = useQuery({
    queryKey: qk.orders.stats,
    queryFn: ordersApi.stats,
    refetchInterval: 60_000,
    select: d => d.AWAITING_DECISION ?? 0
  });

  return (
    <Stack gap="lg">
      {NAV_SECTIONS.map(section => {
        const links = section.links.filter(l => !l.roles || hasRole(...l.roles));
        if (links.length === 0) return null;
        return (
          <div key={section.title}>
            <Text size="xs" fw={600} c="dimmed" tt="uppercase" lts={0.6} px="sm" mb={6}>
              {section.title}
            </Text>
            <Stack gap={2}>
              {links.map(link => {
                const active = link.to === '/' ? location.pathname === '/' : location.pathname.startsWith(link.to);
                const badge =
                  link.to === '/tickets' && openTickets.data
                    ? { n: openTickets.data, color: 'red' }
                    : link.to === '/orders' && awaiting.data
                      ? { n: awaiting.data, color: 'orange' }
                      : undefined;
                return (
                  <NavLink
                    key={link.to}
                    component={RouterNavLink}
                    to={link.to}
                    label={link.label}
                    active={active}
                    leftSection={<link.icon size={19} stroke={1.6} />}
                    rightSection={
                      badge ? (
                        <Tooltip
                          label={link.to === '/orders' ? 'Ждут решения по складу' : 'Открытые тикеты'}
                          position="right"
                        >
                          <Badge size="xs" color={badge.color} variant="filled" circle={badge.n < 10}>
                            {badge.n}
                          </Badge>
                        </Tooltip>
                      ) : undefined
                    }
                    onClick={onNavigate}
                    className={classes.navLink}
                    fw={500}
                  />
                );
              })}
            </Stack>
          </div>
        );
      })}
    </Stack>
  );
}

function ColorSchemeToggle() {
  const { setColorScheme } = useMantineColorScheme();
  const computed = useComputedColorScheme('light', { getInitialValueInEffect: true });
  const next = computed === 'dark' ? 'light' : 'dark';
  return (
    <Tooltip label={next === 'dark' ? 'Тёмная тема' : 'Светлая тема'}>
      <ActionIcon variant="default" size="lg" onClick={() => setColorScheme(next)} aria-label="Переключить тему">
        {computed === 'dark' ? <IconSun size={18} /> : <IconMoon size={18} />}
      </ActionIcon>
    </Tooltip>
  );
}

function UserMenu() {
  const user = useCurrentUser();
  const { logout } = useAuth();
  const navigate = useNavigate();

  return (
    <Menu position="bottom-end" width={230}>
      <Menu.Target>
        <UnstyledButton className={classes.user}>
          <Group gap={8} wrap="nowrap">
            <Avatar size={30} radius="xl" color="brand" name={user.username} />
            <Box visibleFrom="xs">
              <Text size="sm" fw={600} lh={1.1}>
                {user.username}
              </Text>
              <Text size="xs" c="dimmed" lh={1.2}>
                {ROLE[user.role].label}
              </Text>
            </Box>
            <IconChevronDown size={14} />
          </Group>
        </UnstyledButton>
      </Menu.Target>
      <Menu.Dropdown>
        <Menu.Label>{user.email}</Menu.Label>
        <Menu.Item leftSection={<IconUserCircle size={16} />} onClick={() => navigate('/account')}>
          Профиль и безопасность
        </Menu.Item>
        <Menu.Item leftSection={<IconKey size={16} />} onClick={() => navigate('/account?tab=security')}>
          Двухфакторная защита
        </Menu.Item>
        <Menu.Divider />
        <Menu.Item color="red" leftSection={<IconLogout size={16} />} onClick={() => void logout()}>
          Выйти
        </Menu.Item>
      </Menu.Dropdown>
    </Menu>
  );
}
