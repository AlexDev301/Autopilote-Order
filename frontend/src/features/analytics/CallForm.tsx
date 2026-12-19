import { Button, Group, Select, Stack, Textarea } from '@mantine/core';
import { modals } from '@mantine/modals';
import { useState } from 'react';

import type { CallStatus } from '@/api/types';

import { callStatusOptions, useSetCall } from './call-hooks';

/** Статус звонка и заметка (что сказал покупатель, когда перезвонить) */
export function CallForm({ id, status, note }: { id: number; status: CallStatus | null; note: string | null }) {
  const setCall = useSetCall();
  const [s, setS] = useState<CallStatus>(status ?? 'TO_CALL');
  const [n, setN] = useState(note ?? '');
  return (
    <Stack gap="sm">
      <Select
        label="Статус звонка"
        allowDeselect={false}
        data={callStatusOptions}
        value={s}
        onChange={v => v && setS(v as CallStatus)}
      />
      <Textarea
        label="Заметка"
        placeholder="Например: подождёт до пятницы, перезвонить после 18:00"
        autosize
        minRows={3}
        maxLength={1000}
        value={n}
        onChange={e => setN(e.currentTarget.value)}
      />
      <Group justify="space-between" mt="xs">
        {status ? (
          <Button
            variant="subtle"
            color="gray"
            onClick={() =>
              setCall.mutate(
                { id, dto: { callStatus: null, callNote: n.trim() || null } },
                { onSuccess: () => modals.closeAll() }
              )
            }
          >
            Убрать из обзвона
          </Button>
        ) : (
          <span />
        )}
        <Button
          loading={setCall.isPending}
          onClick={() =>
            setCall.mutate(
              { id, dto: { callStatus: s, callNote: n.trim() || null } },
              { onSuccess: () => modals.closeAll() }
            )
          }
        >
          Сохранить
        </Button>
      </Group>
    </Stack>
  );
}
