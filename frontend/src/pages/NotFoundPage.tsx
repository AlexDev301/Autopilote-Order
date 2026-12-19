import { Button, Stack, Text, Title } from '@mantine/core';
import { Link } from 'react-router';

export function NotFoundPage() {
  return (
    <Stack align="center" py={80} gap="sm">
      <Title order={1} fz={64} style={{ letterSpacing: -2 }}>
        404
      </Title>
      <Text c="dimmed">Такой страницы нет</Text>
      <Button component={Link} to="/" variant="light">
        На главную
      </Button>
    </Stack>
  );
}
