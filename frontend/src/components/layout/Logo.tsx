import { Box, Group, Text } from '@mantine/core';
import { Link } from 'react-router';

import { LogoMark } from '@/components/brand/LogoMark';

export function Logo() {
  return (
    <Group
      gap={12}
      wrap="nowrap"
      renderRoot={props => <Link to="/" aria-label="На главную" {...props} />}
      style={{ textDecoration: 'none', color: 'var(--mantine-color-text)' }}
    >
      <LogoMark height={34} />
      <Box visibleFrom="xs" style={{ borderLeft: '1px solid var(--app-border)', paddingLeft: 12 }}>
        <Text fw={750} size="md" lh={1} lts={-0.2}>
          Autopilote Order
        </Text>
        <Text size="xs" c="dimmed" lh={1.3}>
          панель управления
        </Text>
      </Box>
    </Group>
  );
}
