import { Button, Stack, Text, ThemeIcon, Title } from '@mantine/core';
import { IconLock } from '@tabler/icons-react';
import { Link } from 'react-router';

export function ForbiddenPage() {
  return (
    <Stack align="center" py={80} gap="sm">
      <ThemeIcon size={64} radius="xl" variant="light" color="gray">
        <IconLock size={32} />
      </ThemeIcon>
      <Title order={2}>Нет доступа</Title>
      <Text c="dimmed">Раздел доступен только администраторам</Text>
      <Button component={Link} to="/" variant="light">
        На главную
      </Button>
    </Stack>
  );
}
