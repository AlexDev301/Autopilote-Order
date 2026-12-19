import { ActionIcon, Button, Card, FileButton, Group, Menu, SegmentedControl, Text, Tooltip } from '@mantine/core';
import { modals } from '@mantine/modals';
import { IconDownload, IconEye, IconFiles, IconTrash, IconUpload } from '@tabler/icons-react';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { DataTable } from 'mantine-datatable';
import { useState } from 'react';

import { qk } from '@/api/query-keys';
import { filesApi } from '@/api/services';
import type { FileKind, StoredFile } from '@/api/types';
import { ImageViewer } from '@/components/ImageViewer';
import { EnumBadge, PageHeader, QueryError } from '@/components/ui';
import { useAuth } from '@/features/auth/auth-context';
import { formatBytes, formatDateTime } from '@/lib/format';
import { FILE_KIND } from '@/lib/labels';
import { PAGE_SIZES, useUrlParams } from '@/lib/use-url-params';

type Param = 'kind' | 'page' | 'limit';

export default function FilesPage() {
  const { hasRole } = useAuth();
  const queryClient = useQueryClient();
  const url = useUrlParams<Param>();
  const query = {
    kind: url.get('kind') as FileKind | undefined,
    page: url.getNumber('page') ?? 1,
    limit: url.getNumber('limit') ?? 50
  };
  const files = useQuery({
    queryKey: qk.files.list(query),
    queryFn: () => filesApi.list(query),
    placeholderData: keepPreviousData
  });
  // Картинки на странице - листаются в окне просмотра
  const images = (files.data?.items ?? []).filter(f => f.url && isImage(f));
  const [viewing, setViewing] = useState<number | null>(null);

  const invalidate = () => queryClient.invalidateQueries({ queryKey: qk.files.all });
  const upload = useMutation({
    mutationFn: ({ file, kind }: { file: File; kind: FileKind }) => filesApi.upload(file, kind),
    onSuccess: invalidate,
    meta: { successMessage: 'Файл загружен' }
  });
  const remove = useMutation({
    mutationFn: (id: number) => filesApi.remove(id),
    onSuccess: invalidate,
    meta: { successMessage: 'Файл удалён' }
  });

  const confirmRemove = (f: StoredFile) =>
    modals.openConfirmModal({
      title: 'Удалить файл?',
      children: (
        <Text size="sm">
          «{f.originalName ?? f.key}» будет удалён из хранилища. Ссылки на него (в заявках, тикетах) перестанут
          работать.
        </Text>
      ),
      labels: { confirm: 'Удалить', cancel: 'Отмена' },
      confirmProps: { color: 'red' },
      onConfirm: () => remove.mutate(f.id)
    });

  return (
    <>
      <PageHeader
        title="Файлы"
        description="PDF ТТН и скриншоты в хранилище S3"
        icon={IconFiles}
        actions={
          <Menu position="bottom-end">
            <Menu.Target>
              <Button leftSection={<IconUpload size={16} />} loading={upload.isPending}>
                Загрузить
              </Button>
            </Menu.Target>
            <Menu.Dropdown>
              {(Object.keys(FILE_KIND) as FileKind[]).map(kind => (
                <FileButton
                  key={kind}
                  onChange={file => file && upload.mutate({ file, kind })}
                  accept={kind === 'TTN' ? 'application/pdf' : kind === 'SCREENSHOT' ? 'image/*' : undefined}
                >
                  {props => <Menu.Item {...props}>{FILE_KIND[kind].label}</Menu.Item>}
                </FileButton>
              ))}
            </Menu.Dropdown>
          </Menu>
        }
      />

      <SegmentedControl
        mb="md"
        value={query.kind ?? 'ALL'}
        onChange={v => url.set({ kind: v === 'ALL' ? null : v })}
        data={[
          { value: 'ALL', label: 'Все' },
          ...(Object.keys(FILE_KIND) as FileKind[]).map(k => ({ value: k, label: FILE_KIND[k].label }))
        ]}
      />

      {files.isError ? (
        <QueryError error={files.error} onRetry={() => void files.refetch()} />
      ) : (
        <Card p={0}>
          <DataTable<StoredFile>
            minHeight={240}
            horizontalSpacing="md"
            verticalSpacing="sm"
            records={files.data?.items ?? []}
            fetching={files.isFetching}
            totalRecords={files.data?.total ?? 0}
            page={query.page}
            onPageChange={p => url.set({ page: p })}
            recordsPerPage={query.limit}
            recordsPerPageOptions={PAGE_SIZES}
            onRecordsPerPageChange={n => url.set({ limit: n })}
            recordsPerPageLabel="На странице"
            paginationText={({ from, to, totalRecords }) => `${from}-${to} из ${totalRecords}`}
            noRecordsText="Файлов нет"
            columns={[
              {
                accessor: 'originalName',
                title: 'Файл',
                render: f => (
                  <div style={{ minWidth: 0 }}>
                    <Text size="sm" fw={500} truncate maw={420}>
                      {f.originalName ?? f.key.split('/').pop()}
                    </Text>
                    <Text size="xs" c="dimmed" ff="monospace" truncate maw={420}>
                      {f.key}
                    </Text>
                  </div>
                )
              },
              { accessor: 'kind', title: 'Тип', render: f => <EnumBadge value={f.kind} map={FILE_KIND} /> },
              { accessor: 'size', title: 'Размер', textAlign: 'right', render: f => formatBytes(f.size) },
              { accessor: 'uploadedBy', title: 'Загрузил', render: f => f.uploadedBy ?? 'сервис' },
              { accessor: 'createdAt', title: 'Дата', render: f => formatDateTime(f.createdAt) },
              {
                accessor: 'actions',
                title: '',
                textAlign: 'right',
                render: f => (
                  <Group gap={4} justify="flex-end" wrap="nowrap">
                    {f.url && isImage(f) && (
                      <Tooltip label="Просмотр">
                        <ActionIcon
                          variant="subtle"
                          onClick={e => {
                            e.stopPropagation();
                            setViewing(images.findIndex(x => x.id === f.id));
                          }}
                          aria-label="Просмотр"
                        >
                          <IconEye size={18} />
                        </ActionIcon>
                      </Tooltip>
                    )}
                    {f.url && (
                      <Tooltip label="Открыть (ссылка временная)">
                        <ActionIcon component="a" href={f.url} target="_blank" rel="noreferrer" aria-label="Открыть">
                          <IconDownload size={18} />
                        </ActionIcon>
                      </Tooltip>
                    )}
                    {hasRole('ADMIN') && (
                      <Tooltip label="Удалить">
                        <ActionIcon color="red" onClick={() => confirmRemove(f)} aria-label="Удалить">
                          <IconTrash size={18} />
                        </ActionIcon>
                      </Tooltip>
                    )}
                  </Group>
                )
              }
            ]}
          />
        </Card>
      )}
      <ImageViewer
        images={images.map(f => ({
          url: f.url,
          title: f.originalName ?? f.key.split('/').pop(),
          meta: `${formatDateTime(f.createdAt)} · ${formatBytes(f.size)}`
        }))}
        index={viewing}
        onIndex={setViewing}
        onClose={() => setViewing(null)}
      />
    </>
  );
}

/** Картинка (скриншот): по типу файла или расширению */
function isImage(f: StoredFile) {
  return f.mimeType ? f.mimeType.startsWith('image/') : /\.(png|jpe?g|webp|gif)$/i.test(f.key);
}
