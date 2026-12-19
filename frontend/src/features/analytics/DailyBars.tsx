import { Box, Group, SegmentedControl, Stack, Table, Text, Tooltip, useComputedColorScheme } from '@mantine/core';
import { useState } from 'react';

import type { AnalyticsDay } from '@/api/types';

/**
 * Заказы по дням: столбик на день, сегменты снизу вверх - оформлено, нет товара, другие ошибки, остальное (в работе, отменено).
 * Цвета проверены на различимость при дальтонизме (светлая и тёмная тема), серый - фон «остального».
 * Каждый сегмент подписан в легенде и во всплывающей подсказке; есть вид таблицей.
 */
const SERIES = [
  { key: 'shipped', label: 'Оформлено / со склада', light: '#0ca678', dark: '#12b886' },
  { key: 'noStock', label: 'Нет товара', light: '#f76707', dark: '#f76707' },
  { key: 'failedOther', label: 'Другие ошибки', light: '#7048e8', dark: '#845ef7' },
  { key: 'rest', label: 'В работе, отменено', light: '#dee2e6', dark: '#3f3f46' }
] as const;

type Key = (typeof SERIES)[number]['key'];

const valueOf = (d: AnalyticsDay, k: Key) =>
  k === 'rest' ? Math.max(0, d.received - d.shipped - d.noStock - d.failedOther) : d[k];

const dayLabel = (day: string) => `${day.slice(8, 10)}.${day.slice(5, 7)}`;
const WEEKDAYS = ['вс', 'пн', 'вт', 'ср', 'чт', 'пт', 'сб'];
const weekday = (day: string) => WEEKDAYS[new Date(`${day}T12:00:00Z`).getUTCDay()];

export function DailyBars({ days }: { days: AnalyticsDay[] }) {
  const [view, setView] = useState<'chart' | 'table'>('chart');
  const scheme = useComputedColorScheme('light');
  const max = Math.max(1, ...days.map(d => d.received));
  // Аккуратная шкала: 3 линии сетки по «круглым» значениям
  const step = niceStep(max / 3);
  const top = Math.max(step, Math.ceil(max / step) * step);
  const ticks = Array.from({ length: Math.round(top / step) + 1 }, (_, i) => i * step);
  const H = 180;
  // При длинном периоде подписываем не каждый день
  const every = days.length > 16 ? Math.ceil(days.length / 10) : 1;

  return (
    <Stack gap="sm">
      <Group justify="space-between" wrap="wrap" gap="xs">
        <Group gap="md" wrap="wrap">
          {SERIES.map(s => (
            <Group key={s.key} gap={6} wrap="nowrap">
              <Box w={10} h={10} style={{ borderRadius: 2, background: scheme === 'dark' ? s.dark : s.light }} />
              <Text size="xs" c="dimmed">
                {s.label}
              </Text>
            </Group>
          ))}
        </Group>
        <SegmentedControl
          size="xs"
          value={view}
          onChange={v => setView(v as 'chart' | 'table')}
          data={[
            { value: 'chart', label: 'График' },
            { value: 'table', label: 'Таблица' }
          ]}
        />
      </Group>

      {view === 'table' ? (
        <Table.ScrollContainer minWidth={520}>
          <Table fz="sm" withTableBorder striped>
            <Table.Thead>
              <Table.Tr>
                <Table.Th>День</Table.Th>
                <Table.Th ta="right">Поступило</Table.Th>
                <Table.Th ta="right">Оформлено</Table.Th>
                <Table.Th ta="right">Нет товара</Table.Th>
                <Table.Th ta="right">Другие ошибки</Table.Th>
              </Table.Tr>
            </Table.Thead>
            <Table.Tbody>
              {days.map(d => (
                <Table.Tr key={d.day}>
                  <Table.Td>
                    {dayLabel(d.day)}, {weekday(d.day)}
                  </Table.Td>
                  <Table.Td ta="right">{d.received}</Table.Td>
                  <Table.Td ta="right">{d.shipped}</Table.Td>
                  <Table.Td ta="right">{d.noStock}</Table.Td>
                  <Table.Td ta="right">{d.failedOther}</Table.Td>
                </Table.Tr>
              ))}
            </Table.Tbody>
          </Table>
        </Table.ScrollContainer>
      ) : (
        <Group gap={0} align="stretch" wrap="nowrap">
          {/* Ось значений */}
          <Box pos="relative" w={32} h={H} style={{ flexShrink: 0 }}>
            {ticks.map(t => (
              <Text
                key={t}
                size="10px"
                c="dimmed"
                pos="absolute"
                right={6}
                bottom={(t / top) * H - 6}
                className="tabular-nums"
              >
                {t}
              </Text>
            ))}
          </Box>
          <Box style={{ flex: 1, minWidth: 0 }}>
            <Box pos="relative" h={H}>
              {/* Сетка - едва заметная */}
              {ticks.map(t => (
                <Box
                  key={t}
                  pos="absolute"
                  left={0}
                  right={0}
                  bottom={(t / top) * H}
                  style={{ borderTop: `1px ${t === 0 ? 'solid' : 'dashed'} var(--mantine-color-default-border)` }}
                />
              ))}
              <Group gap={days.length > 20 ? 2 : 6} h={H} align="flex-end" wrap="nowrap" pos="relative" px={4}>
                {days.map(d => (
                  <Tooltip
                    key={d.day}
                    withArrow
                    label={
                      <Stack gap={2}>
                        <Text size="xs" fw={700}>
                          {dayLabel(d.day)}, {weekday(d.day)}: {d.received} заказов
                        </Text>
                        {SERIES.map(s => (
                          <Text key={s.key} size="xs">
                            {s.label}: {valueOf(d, s.key)}
                          </Text>
                        ))}
                      </Stack>
                    }
                  >
                    {/* Вся колонка - зона наведения, шире самого столбика */}
                    <Box
                      h={H}
                      style={{
                        flex: 1,
                        display: 'flex',
                        flexDirection: 'column',
                        justifyContent: 'flex-end',
                        alignItems: 'center'
                      }}
                    >
                      <Box
                        w="100%"
                        maw={36}
                        style={{
                          display: 'flex',
                          flexDirection: 'column-reverse',
                          gap: 2,
                          borderRadius: '4px 4px 0 0',
                          overflow: 'hidden'
                        }}
                      >
                        {SERIES.map(s => {
                          const v = valueOf(d, s.key);
                          return v > 0 ? (
                            <Box
                              key={s.key}
                              h={Math.max(2, (v / top) * H - 2)}
                              style={{ background: scheme === 'dark' ? s.dark : s.light }}
                            />
                          ) : null;
                        })}
                      </Box>
                    </Box>
                  </Tooltip>
                ))}
              </Group>
            </Box>
            <Group gap={days.length > 20 ? 2 : 6} wrap="nowrap" px={4} mt={4}>
              {days.map((d, i) => (
                <Text
                  key={d.day}
                  size="10px"
                  c="dimmed"
                  ta="center"
                  style={{ flex: 1, minWidth: 0 }}
                  className="tabular-nums"
                >
                  {i % every === 0 ? dayLabel(d.day) : ''}
                </Text>
              ))}
            </Group>
          </Box>
        </Group>
      )}
    </Stack>
  );
}

/** «Круглый» шаг сетки: 1, 2, 5, 10, 20, 50... */
function niceStep(raw: number) {
  if (raw <= 1) return 1;
  const p = 10 ** Math.floor(Math.log10(raw));
  const m = raw / p;
  return (m <= 1 ? 1 : m <= 2 ? 2 : m <= 5 ? 5 : 10) * p;
}
