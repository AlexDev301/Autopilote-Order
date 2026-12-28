import {
  Alert,
  Anchor,
  Badge,
  Button,
  Checkbox,
  Group,
  Modal,
  Pagination,
  Progress,
  Select,
  Stack,
  Table,
  Text
} from '@mantine/core';
import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { qk } from '@/api/query-keys';
import { ordersApi, type OrderSelection, type BulkAction, type BulkResult } from '@/api/services';
import { getErrorMessage } from '@/lib/errors';
import { TASK_STATUS } from '@/lib/labels';

import { titles, type Choice } from './bulk-labels';
const hints = {
  CHECK:
    'Сервис проверит размещённые заказы по API или передаст проверку исполнителю. Действуют правила замены ТТН и сопоставления статусов каждого поставщика.',
  CRM: 'Сервис запросит свежие данные SalesDrive. Для уже оформленных заказов состав товаров сохранится.',
  STOCK:
    'Проверка доступна в очереди, при ошибке и в ожидании решения. Для заданий в очереди сервис заново проверит остатки и выбор склада.',
  RETRY:
    'Задания после ошибки, отмены или паузы вернутся в очередь. Заказы с отказом или риском повторного оформления будут пропущены.',
  STATUS:
    'Меняется только статус задания. Основной статус SalesDrive останется прежним. Создание и отмена заказов у поставщика не запускаются.',
  CONFIRM:
    'Сверьте старые и новые номера. Выбранные замены будут приняты в заданиях и поставлены в очередь отправки в SalesDrive. Старые PDF будут отвязаны.',
  CANCEL: 'Сервис снимет задания с выполнения. Заказы в кабинете поставщика и заявки SalesDrive останутся без отмены.'
};
const states = { ok: 'Готово', queued: 'В очереди', skip: 'Пропущено', error: 'Ошибка' };
const colors = { ok: 'teal', queued: 'blue', skip: 'gray', error: 'red' };
const pageSize = 10;
export function BulkDialog({
  choice,
  selected,
  onClose
}: {
  choice: Choice;
  selected: Map<number, OrderSelection>;
  onClose: (finished: boolean) => void;
}) {
  const [rows] = useState(() =>
    Array.from(selected.values()).sort((a, b) => (choice === 'CHECK' ? (a.supplierId ?? 0) - (b.supplierId ?? 0) : 0))
  );
  const [target, setTarget] = useState<string | null>(null);
  const [phase, setPhase] = useState<'confirm' | 'running' | 'done'>('confirm');
  const [results, setResults] = useState<BulkResult[]>([]);
  const [page, setPage] = useState(1);
  const [stopping, setStopping] = useState(false);
  const [onlyIssues, setOnlyIssues] = useState(false);
  const [failure, setFailure] = useState('');
  const stop = useRef(false);
  const started = useRef(false);
  const client = useQueryClient();
  const running = phase === 'running';
  const finished = phase === 'done';
  const risky = ['RETRY', 'CANCEL', 'STATUS', 'CONFIRM'].includes(choice);
  const candidates = choice === 'CONFIRM' ? rows.filter(r => r.supplierTtnReview) : rows;
  const byId = new Map(results.map(r => [r.id, r]));
  const visible = onlyIssues ? candidates.filter(o => !['ok', 'queued'].includes(byId.get(o.id)?.state ?? '')) : candidates;
  useEffect(
    () => () => {
      stop.current = true;
    },
    []
  );
  useEffect(() => {
    if (!running) return;
    const warn = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = true;
    };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [running]);
  async function start() {
    const action = (choice === 'STATUS' ? target : choice) as BulkAction | null;
    if (!action || started.current || !candidates.length) return;
    started.current = true;
    stop.current = false;
    setPhase('running');
    setPage(1);
    const size = action === 'CRM' || action === 'STOCK' ? 1 : 25;
    try {
      for (let i = 0; i < candidates.length && !stop.current; i += size) {
        const group = candidates.slice(i, i + size);
        const response = await ordersApi.bulk(action, group);
        setResults(prev => [...prev, ...response]);
      }
    } catch (e) {
      setFailure(
        getErrorMessage(e) + '. Операция остановлена. Сверьте результат последнего запроса в карточках перед повтором.'
      );
    } finally {
      setPhase('done');
      for (const queryKey of [qk.orders.all, qk.tickets.all, qk.crm.all, qk.productLookup.status])
        void client.invalidateQueries({ queryKey });
    }
  }
  const close = () => {
    if (!running) onClose(finished);
  };
  return (
    <Modal
      opened
      onClose={close}
      title={titles[choice]}
      size="lg"
      withCloseButton={!running}
      closeOnClickOutside={false}
      closeOnEscape={!running}
    >
      <Stack gap="sm">
        {phase === 'confirm' && (
          <>
            <Alert color={risky ? 'orange' : 'blue'}>{hints[choice]}</Alert>
            {choice === 'STATUS' && (
              <Select
                label="Новый статус задания"
                placeholder="Выберите статус"
                value={target}
                onChange={setTarget}
                data={[
                  { value: 'COMPLETED', label: 'Выполнено' },
                  { value: 'FAILED', label: 'Ошибка' }
                ]}
              />
            )}
            <Text size="sm">
              Выбрано {rows.length}
              {choice === 'CONFIRM' && ' · предложено замен ' + candidates.length}. Изменившиеся и неподходящие задания будут
              пропущены.
            </Text>
          </>
        )}
        {phase !== 'confirm' && (
          <>
            <Text fw={600} size="sm">
              {running ? 'Выполняется' : results.length === candidates.length ? 'Завершено' : 'Остановлено'} ·{' '}
              {results.length} из {candidates.length}
            </Text>
            <Progress value={(100 * results.length) / candidates.length} />
            {running && (
              <Text size="xs" c="dimmed">
                Оставьте страницу открытой до окончания операции.
              </Text>
            )}
            {failure && <Alert color="red">{failure}</Alert>}
            <Group gap="xs">
              {(Object.keys(states) as BulkResult['state'][]).map(k => (
                <Badge key={k} variant="light" color={colors[k]}>
                  {states[k]} · {results.filter(r => r.state === k).length}
                </Badge>
              ))}
            </Group>
            {finished && (
              <Checkbox
                size="sm"
                checked={onlyIssues}
                onChange={e => {
                  setOnlyIssues(e.currentTarget.checked);
                  setPage(1);
                }}
                label="Только пропуски, ошибки и задания без ответа"
              />
            )}
          </>
        )}
        {!!visible.length && (
          <Table verticalSpacing="xs" fz="sm">
            <Table.Thead>
              <Table.Tr>
                <Table.Th>Заявка</Table.Th>
                <Table.Th>
                  {phase !== 'confirm' ? 'Результат' : choice === 'CONFIRM' ? 'Прежняя → новая ТТН' : 'Статус задания'}
                </Table.Th>
              </Table.Tr>
            </Table.Thead>
            <Table.Tbody>
              {visible.slice((page - 1) * pageSize, page * pageSize).map(o => {
                const result = byId.get(o.id);
                return (
                  <Table.Tr key={o.id}>
                    <Table.Td>
                      <Anchor href={'/orders/' + o.id} target="_blank" rel="noopener" size="sm">
                        #{o.originalId}
                      </Anchor>
                    </Table.Td>
                    <Table.Td style={{ overflowWrap: 'anywhere' }}>
                      {result ? (
                        <Text size="sm" c={colors[result.state]}>
                          {result.message}
                        </Text>
                      ) : phase !== 'confirm' ? (
                        finished ? (
                          'Нет результата'
                        ) : (
                          'Ожидает'
                        )
                      ) : choice === 'CONFIRM' ? (
                        (o.supplierTtnReview?.from || 'Без номера') + ' → ' + o.supplierTtnReview?.to
                      ) : (
                        TASK_STATUS[o.taskStatus].label
                      )}
                    </Table.Td>
                  </Table.Tr>
                );
              })}
            </Table.Tbody>
          </Table>
        )}
        {visible.length > pageSize && (
          <Pagination size="sm" total={Math.ceil(visible.length / pageSize)} value={page} onChange={setPage} />
        )}
        <Group justify="flex-end">
          {!running && (
            <Button variant="default" onClick={close}>
              {finished ? 'Закрыть' : 'Отмена'}
            </Button>
          )}
          {running && (
            <Button
              color="orange"
              variant="light"
              disabled={stopping}
              onClick={() => {
                stop.current = true;
                setStopping(true);
              }}
            >
              {stopping ? 'Останавливаем после текущего запроса' : 'Остановить'}
            </Button>
          )}
          {phase === 'confirm' && (
            <Button
              color={choice === 'CANCEL' ? 'red' : undefined}
              onClick={start}
              disabled={!candidates.length || (choice === 'STATUS' && !target)}
            >
              {choice === 'CONFIRM' ? 'Принять и отправить в CRM' : 'Выполнить'} ({candidates.length})
            </Button>
          )}
        </Group>
      </Stack>
    </Modal>
  );
}
