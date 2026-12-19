/** Элементы оформления документации: заголовки с якорями, таблицы полей, блоки кода */
import {
  Alert,
  Box,
  Code,
  CopyButton,
  Group,
  ActionIcon,
  ScrollArea,
  Table,
  Text,
  Title,
  Tooltip
} from '@mantine/core';
import { IconBulb, IconCheck, IconCopy } from '@tabler/icons-react';
import type { ReactNode } from 'react';

/** Заголовок раздела: id нужен оглавлению и ссылкам вида /docs#popups */
export function H2({ id, children }: { id: string; children: ReactNode }) {
  return (
    <Title order={2} id={id} mt={40} mb="sm" style={{ scrollMarginTop: 80 }}>
      {children}
    </Title>
  );
}

export function H3({ id, children }: { id: string; children: ReactNode }) {
  return (
    <Title order={3} id={id} mt="lg" mb="xs" style={{ scrollMarginTop: 80 }}>
      {children}
    </Title>
  );
}

export function P({ children }: { children: ReactNode }) {
  return (
    <Text size="sm" lh={1.65} mb="sm">
      {children}
    </Text>
  );
}

/** Таблица «поле - пример - описание» */
export function FieldTable({
  rows,
  head = ['Поле', 'Пример / значения', 'Зачем']
}: {
  rows: ReactNode[][];
  head?: string[];
}) {
  return (
    <Table.ScrollContainer minWidth={640} mb="md">
      <Table withTableBorder verticalSpacing="xs" fz="sm">
        <Table.Thead>
          <Table.Tr>
            {head.map(h => (
              <Table.Th key={h}>{h}</Table.Th>
            ))}
          </Table.Tr>
        </Table.Thead>
        <Table.Tbody>
          {rows.map((r, i) => (
            <Table.Tr key={i}>
              {r.map((c, j) => (
                <Table.Td key={j} style={{ verticalAlign: 'top' }}>
                  {c}
                </Table.Td>
              ))}
            </Table.Tr>
          ))}
        </Table.Tbody>
      </Table>
    </Table.ScrollContainer>
  );
}

/** Блок кода с кнопкой «Копировать» */
export function CodeBlock({ code, maxHeight }: { code: string; maxHeight?: number }) {
  return (
    <Box pos="relative" mb="md">
      <ScrollArea.Autosize mah={maxHeight} type="auto">
        {/* Справа - место под кнопку «Копировать», чтобы она не закрывала первую строку */}
        <Code block fz={12.5} pr={56} style={{ lineHeight: 1.6, whiteSpace: 'pre', tabSize: 2 }}>
          {code}
        </Code>
      </ScrollArea.Autosize>
      <CopyButton value={code} timeout={1500}>
        {({ copied, copy }) => (
          <Tooltip label={copied ? 'Скопировано' : 'Копировать'}>
            <ActionIcon
              variant="default"
              onClick={copy}
              pos="absolute"
              top={8}
              right={14}
              aria-label="Копировать код"
              color={copied ? 'teal' : undefined}
            >
              {copied ? <IconCheck size={16} /> : <IconCopy size={16} />}
            </ActionIcon>
          </Tooltip>
        )}
      </CopyButton>
    </Box>
  );
}

export function Tip({ children, title }: { children: ReactNode; title?: string }) {
  return (
    <Alert variant="light" color="gray" icon={<IconBulb size={18} />} title={title} mb="md">
      <Text size="sm" lh={1.6}>
        {children}
      </Text>
    </Alert>
  );
}

/** Нумерованный шаг инструкции */
export function Step({ n, children }: { n: number; children: ReactNode }) {
  return (
    <Group align="flex-start" gap="sm" wrap="nowrap" mb="xs">
      <Box
        w={24}
        h={24}
        style={{
          borderRadius: '50%',
          border: '1px solid var(--mantine-color-default-border)',
          display: 'grid',
          placeItems: 'center',
          flexShrink: 0,
          fontSize: 12,
          fontWeight: 600
        }}
      >
        {n}
      </Box>
      <Text size="sm" lh={1.65}>
        {children}
      </Text>
    </Group>
  );
}
