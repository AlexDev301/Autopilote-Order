import { ActionIcon, Anchor, Group, Image, Modal, Stack, Text, Tooltip } from '@mantine/core';
import { useHotkeys } from '@mantine/hooks';
import { IconChevronLeft, IconChevronRight, IconExternalLink } from '@tabler/icons-react';
import type { ReactNode } from 'react';

export type ViewerImage = {
  url: string | null;
  /** Подпись под картинкой (шаг, имя файла) */
  title?: ReactNode;
  /** Мелкая строка: дата, размер, этап */
  meta?: ReactNode;
};

/**
 * Просмотр картинок в окне панели (без перехода на S3 в новой вкладке).
 * Стрелки на экране и клавиши ← → листают, Esc закрывает. «Открыть оригинал» - если нужен полный размер.
 */
export function ImageViewer({
  images,
  index,
  onIndex,
  onClose
}: {
  images: ViewerImage[];
  /** Открытая картинка; null - окно закрыто */
  index: number | null;
  onIndex: (i: number) => void;
  onClose: () => void;
}) {
  const open = index !== null && images.length > 0;
  const i = open ? Math.min(Math.max(index, 0), images.length - 1) : 0;
  const img = images[i];
  const many = images.length > 1;
  const prev = () => open && many && onIndex((i - 1 + images.length) % images.length);
  const next = () => open && many && onIndex((i + 1) % images.length);
  useHotkeys([
    ['ArrowLeft', prev],
    ['ArrowRight', next]
  ]);

  return (
    <Modal
      opened={open}
      onClose={onClose}
      size="90%"
      centered
      title={
        <Text size="sm" fw={600}>
          {many ? `Скриншот ${i + 1} из ${images.length}` : 'Просмотр'}
        </Text>
      }
    >
      {img && (
        <Stack gap="sm">
          <Group gap="xs" wrap="nowrap" align="center">
            {many && (
              <Tooltip label="Предыдущий (←)">
                <ActionIcon variant="default" size="lg" onClick={prev} aria-label="Предыдущий скриншот">
                  <IconChevronLeft size={18} />
                </ActionIcon>
              </Tooltip>
            )}
            <div style={{ flex: 1, minWidth: 0, display: 'flex', justifyContent: 'center' }}>
              <Image
                src={img.url}
                alt={typeof img.title === 'string' ? img.title : 'Скриншот'}
                fit="contain"
                mah="72vh"
                w="auto"
                maw="100%"
                radius="sm"
                fallbackSrc="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg'/%3E"
                style={{ border: '1px solid var(--mantine-color-default-border)' }}
              />
            </div>
            {many && (
              <Tooltip label="Следующий (→)">
                <ActionIcon variant="default" size="lg" onClick={next} aria-label="Следующий скриншот">
                  <IconChevronRight size={18} />
                </ActionIcon>
              </Tooltip>
            )}
          </Group>
          <Group justify="space-between" gap="sm" wrap="nowrap" align="flex-start">
            <Stack gap={2} style={{ minWidth: 0 }}>
              {img.title && <Text size="sm">{img.title}</Text>}
              {img.meta && (
                <Text size="xs" c="dimmed" component="div">
                  {img.meta}
                </Text>
              )}
            </Stack>
            {img.url && (
              <Anchor href={img.url} target="_blank" rel="noreferrer" size="xs" style={{ flexShrink: 0 }}>
                <Group gap={4} wrap="nowrap">
                  <IconExternalLink size={14} />
                  Открыть оригинал
                </Group>
              </Anchor>
            )}
          </Group>
        </Stack>
      )}
    </Modal>
  );
}
