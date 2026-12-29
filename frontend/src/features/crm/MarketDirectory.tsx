import {
  ActionIcon,
  Button,
  Card,
  getDefaultZIndex,
  Group,
  Loader,
  Modal,
  Stack,
  Table,
  Text,
  TextInput,
  Title,
  Tooltip
} from '@mantine/core';
import { modals } from '@mantine/modals';
import { IconPencil, IconPlus, IconTrash } from '@tabler/icons-react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';

import { directoryApi, type CrmMarket, type MarketChange, type MarketDirectory } from '@/api/services';
import { QueryError } from '@/components/ui';
import { catalogKey, keyOf } from './site-catalog';

import { directoryKey, useDirectory } from './market-queries';

type EditorProps = {
  directory: MarketDirectory;
  item?: CrmMarket;
  remove?: boolean;
  onAdd?: (name: string) => void;
};

function openEditor(props: EditorProps) {
  const modalId = modals.open({
    title: props.remove ? 'Удалить маркетплейс?' : props.item ? 'Переименовать маркетплейс' : 'Новый маркетплейс',
    children: <Editor {...props} close={() => modals.close(modalId)} />
  });
}

function Editor({ directory, item, remove, close, onAdd }: EditorProps & { close: () => void }) {
  const client = useQueryClient();
  const [value, setValue] = useState(item?.name ?? '');
  const name = value.trim();
  const duplicate = directory.items.some(row => row.name !== item?.name && keyOf(row.name) === keyOf(name));
  const error = duplicate
    ? 'Такой маркетплейс уже есть'
    : name && !/^[\p{L}\p{N} ._+&'’()/-]+$/u.test(name)
      ? 'Используйте буквы, цифры, пробелы и знаки . _ + & ’ ( ) / -'
      : null;
  const disabled = !remove && (!name || !!error || name === item?.name);
  const save = useMutation({
    mutationFn: (change: MarketChange) => directoryApi.change(change, directory.version),
    onSuccess: (data, change) => {
      client.setQueryData(directoryKey, data);
      if (change.action === 'rename') {
        client.removeQueries({ queryKey: catalogKey, type: 'inactive' });
        client.removeQueries({
          predicate: q => q.queryKey[0] === 'suppliers' && q.queryKey[2] === 'marketplace',
          type: 'inactive'
        });
        void client.invalidateQueries({ queryKey: ['orders'] });
      }
      if (change.action === 'add') onAdd?.(change.name);
      close();
    },
    onError: () => void client.invalidateQueries({ queryKey: directoryKey }),
    meta: { successMessage: remove ? 'Маркетплейс удалён' : 'Маркетплейс сохранён' }
  });
  return (
    <form
      onSubmit={e => {
        e.preventDefault();
        if (disabled || save.isPending) return;
        if (!item) save.mutate({ action: 'add', name });
        else if (remove) save.mutate({ action: 'delete', previous: item.name });
        else save.mutate({ action: 'rename', previous: item.name, name });
      }}
    >
      <Stack>
        {remove ? (
          <Text>Удалить «{item?.name}» из общего справочника?</Text>
        ) : (
          <>
            <TextInput
              label="Название маркетплейса"
              maxLength={100}
              data-autofocus
              value={value}
              onChange={e => setValue(e.currentTarget.value)}
              error={error}
              disabled={save.isPending}
            />
            <Text size="sm" c="dimmed">
              {item
                ? 'Название изменится во всех привязках. Отдельно заданные названия у поставщиков сохранятся. Если поле у поставщика пустое, при оформлении будет использоваться новое название.'
                : 'Название сохранится в общем справочнике и станет доступно для всех сайтов и поставщиков.'}
            </Text>
          </>
        )}
        <Group justify="end">
          <Button variant="default" onClick={close} disabled={save.isPending}>
            Отмена
          </Button>
          <Button color={remove ? 'red' : undefined} type="submit" disabled={disabled} loading={save.isPending}>
            {remove ? 'Удалить' : item ? 'Переименовать' : 'Добавить'}
          </Button>
        </Group>
      </Stack>
    </form>
  );
}

export function AddMarket({
  directory,
  onAdd,
  disabled
}: {
  directory?: MarketDirectory;
  onAdd?: (name: string) => void;
  disabled?: boolean;
}) {
  const [draft, setDraft] = useState<MarketDirectory | null>(null);
  return (
    <>
      <Button
        variant="light"
        disabled={disabled || !directory}
        leftSection={<IconPlus size={16} />}
        onClick={() => directory && setDraft(directory)}
      >
        Добавить маркетплейс
      </Button>
      <Modal
        zIndex={getDefaultZIndex('modal') + 10}
        title="Новый маркетплейс"
        opened={!!draft}
        onClose={() => setDraft(null)}
        centered
      >
        {draft && <Editor directory={draft} onAdd={onAdd} close={() => setDraft(null)} />}
      </Modal>
    </>
  );
}

export function MarketDirectoryTab() {
  const query = useDirectory();
  if (query.isError) return <QueryError error={query.error} onRetry={() => void query.refetch()} />;
  if (!query.data) return <Loader size="sm" />;
  const directory = query.data;
  return (
    <Card p="lg">
      <Stack>
        <Group justify="space-between">
          <Title order={4}>Маркетплейсы</Title>
          <AddMarket directory={directory} />
        </Group>
        <Text size="sm" c="dimmed">
          Добавьте площадку, затем выберите её на вкладке «Сайты». В настройках поставщика укажите точное название
          пункта в его кабинете. Для удаления сначала отвяжите сайты и поставщиков.
        </Text>
        {directory.items.length === 0 ? (
          <Text ta="center" c="dimmed" py="lg">
            В справочнике пока нет маркетплейсов
          </Text>
        ) : (
          <Table.ScrollContainer minWidth={590}>
            <Table verticalSpacing="sm">
              <Table.Thead>
                <Table.Tr>
                  <Table.Th>Маркетплейс</Table.Th>
                  <Table.Th>Сайты CRM</Table.Th>
                  <Table.Th>Поставщики</Table.Th>
                  <Table.Th w={94} />
                </Table.Tr>
              </Table.Thead>
              <Table.Tbody>
                {directory.items.map(item => {
                  const linked = !!(item.sites.length || item.suppliers.length);
                  return (
                    <Table.Tr key={item.name}>
                      <Table.Td fw={600} style={{ overflowWrap: 'anywhere' }}>
                        {item.name}
                      </Table.Td>
                      <Table.Td style={{ overflowWrap: 'anywhere' }}>
                        {item.sites.join(', ') || 'Нет привязок'}
                      </Table.Td>
                      <Table.Td>{item.suppliers.join(', ') || 'Нет привязок'}</Table.Td>
                      <Table.Td>
                        <Group gap="xs" wrap="nowrap">
                          <Tooltip label="Переименовать">
                            <ActionIcon
                              aria-label={'Переименовать ' + item.name}
                              variant="subtle"
                              onClick={() => openEditor({ directory, item })}
                            >
                              <IconPencil size={17} />
                            </ActionIcon>
                          </Tooltip>
                          <Tooltip label={linked ? 'Сначала отвяжите сайты и поставщиков' : 'Удалить'}>
                            <span>
                              <ActionIcon
                                variant="subtle"
                                color="red"
                                disabled={linked}
                                aria-label={'Удалить ' + item.name}
                                onClick={() => openEditor({ directory, item, remove: true })}
                              >
                                <IconTrash size={17} />
                              </ActionIcon>
                            </span>
                          </Tooltip>
                        </Group>
                      </Table.Td>
                    </Table.Tr>
                  );
                })}
              </Table.Tbody>
            </Table>
          </Table.ScrollContainer>
        )}
      </Stack>
    </Card>
  );
}
