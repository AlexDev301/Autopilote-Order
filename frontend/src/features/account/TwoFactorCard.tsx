import {
  Alert,
  Anchor,
  Badge,
  Box,
  Button,
  Card,
  Center,
  Group,
  List,
  Paper,
  PasswordInput,
  PinInput,
  Stack,
  Stepper,
  Text,
  ThemeIcon,
  Title
} from '@mantine/core';
import { useForm } from '@mantine/form';
import { modals } from '@mantine/modals';
import { IconAlertTriangle, IconShieldCheck, IconShieldOff } from '@tabler/icons-react';
import { useMutation } from '@tanstack/react-query';
import { zod4Resolver } from 'mantine-form-zod-resolver';
import { QRCodeSVG } from 'qrcode.react';
import { useState } from 'react';
import { z } from 'zod';

import { authApi } from '@/api/services';
import type { TwoFactorSetup } from '@/api/types';
import { CopyValue } from '@/components/ui';
import { useAuth, useCurrentUser } from '@/features/auth/auth-context';
import { getErrorMessage } from '@/lib/errors';
import { notify } from '@/lib/notify';
import { otpCodeSchema } from '@/lib/validation';

/**
 * Двухфакторная защита (TOTP, RFC 6238).
 * Включение - в два шага: сервер выдаёт секрет → пользователь подтверждает кодом из приложения.
 * Пока код не подтверждён, 2FA не включается: так нельзя «запереть» себя неправильно отсканированным QR.
 */
export function TwoFactorCard() {
  const user = useCurrentUser();

  return (
    <Card>
      <Group justify="space-between" align="flex-start" mb="md" wrap="nowrap">
        <Group gap="md" wrap="nowrap">
          <ThemeIcon size={44} radius="md" variant="light" color={user.twoFactorEnabled ? 'teal' : 'orange'}>
            {user.twoFactorEnabled ? <IconShieldCheck size={24} /> : <IconShieldOff size={24} />}
          </ThemeIcon>
          <div>
            <Title order={3}>Двухфакторная защита</Title>
            <Text size="sm" c="dimmed">
              При входе, кроме пароля, нужен одноразовый код из приложения на телефоне
            </Text>
          </div>
        </Group>
        <Badge size="lg" color={user.twoFactorEnabled ? 'teal' : 'orange'}>
          {user.twoFactorEnabled ? 'Включена' : 'Выключена'}
        </Badge>
      </Group>
      {user.twoFactorEnabled ? <EnabledState /> : <SetupFlow />}
    </Card>
  );
}

function SetupFlow() {
  const { dropSession } = useAuth();
  const [setup, setSetup] = useState<TwoFactorSetup | null>(null);
  const [code, setCode] = useState('');
  const [error, setError] = useState<string | null>(null);

  const start = useMutation({ mutationFn: authApi.setupTwoFactor, onSuccess: setSetup });
  const enable = useMutation({
    mutationFn: (c: string) => authApi.enableTwoFactor(c),
    // Сервер завершает все сессии, включая текущую: дальше вход только с кодом
    onSuccess: () => {
      notify.success('Защита включена. Войдите снова - теперь с кодом из приложения');
      dropSession();
    },
    onError: e => {
      setError(getErrorMessage(e, 'Неверный код'));
      setCode('');
    },
    meta: { silentError: true }
  });

  const submit = (value: string) => {
    if (!otpCodeSchema.safeParse(value).success || enable.isPending) return;
    setError(null);
    enable.mutate(value);
  };

  const active = setup ? 1 : 0;

  return (
    <Stepper active={active} size="sm" mt="sm" allowNextStepsSelect={false}>
      <Stepper.Step label="Приложение" description="Установите аутентификатор">
        <Stack gap="sm" mt="md">
          <Text size="sm">Подойдёт любое приложение с одноразовыми кодами (TOTP):</Text>
          <List size="sm" spacing={2}>
            <List.Item>Google Authenticator, Microsoft Authenticator</List.Item>
            <List.Item>1Password, Bitwarden, Aegis (Android), Raivo (iOS)</List.Item>
          </List>
          <Group>
            <Button onClick={() => start.mutate()} loading={start.isPending}>
              Установлено, продолжить
            </Button>
          </Group>
        </Stack>
      </Stepper.Step>

      <Stepper.Step label="Подтверждение" description="Отсканируйте QR и введите код">
        {setup && (
          <Group align="flex-start" gap="xl" mt="md" wrap="wrap">
            <Paper p="md" bg="white" withBorder radius="md">
              {/* QR рисуется в браузере: секрет никуда не отправляется (в отличие от внешних QR-сервисов) */}
              <QRCodeSVG value={setup.otpauthUrl} size={188} level="M" marginSize={0} />
            </Paper>
            <Stack gap="sm" style={{ flex: 1, minWidth: 260 }}>
              <div>
                <Text size="sm" fw={500}>
                  1. Отсканируйте QR-код приложением
                </Text>
                <Text size="xs" c="dimmed">
                  Не получается? Добавьте вручную ключ:
                </Text>
                <Box mt={4}>
                  <CopyValue value={setup.secret} label={setup.secret.replace(/(.{4})/g, '$1 ').trim()} />
                </Box>
              </div>
              <div>
                <Text size="sm" fw={500} mb={6}>
                  2. Введите 6 цифр из приложения
                </Text>
                <PinInput
                  length={6}
                  type="number"
                  oneTimeCode
                  value={code}
                  onChange={setCode}
                  onComplete={submit}
                  disabled={enable.isPending}
                  error={!!error}
                  aria-label="Код из приложения"
                />
                {error && (
                  <Text size="sm" c="red" mt={6}>
                    {error}
                  </Text>
                )}
              </div>
              <Text size="xs" c="dimmed">
                После включения все сессии завершатся - войдите заново, уже с кодом.
              </Text>
              <Group gap="xs">
                <Button onClick={() => submit(code)} loading={enable.isPending} disabled={code.length !== 6}>
                  Включить защиту
                </Button>
                <Button
                  variant="subtle"
                  color="gray"
                  onClick={() => {
                    setSetup(null);
                    setCode('');
                    setError(null);
                  }}
                >
                  Отмена
                </Button>
              </Group>
            </Stack>
          </Group>
        )}
      </Stepper.Step>
    </Stepper>
  );
}

function EnabledState() {
  return (
    <Stack gap="sm">
      <Text size="sm">
        Код из приложения спрашивается при каждом входе в панель. Сменили телефон - сначала отключите защиту здесь,
        затем включите заново и отсканируйте новый QR.
      </Text>
      <Alert variant="light" color="yellow" icon={<IconAlertTriangle size={18} />} p="sm">
        <Text size="sm">
          Потеряете телефон - войти не получится, восстановить доступ сможет только администратор сервера. Совет: при
          настройке сохраняйте ключ ещё и в менеджере паролей.
        </Text>
      </Alert>
      <Group>
        <Button variant="light" color="red" leftSection={<IconShieldOff size={16} />} onClick={openDisableModal}>
          Отключить
        </Button>
      </Group>
    </Stack>
  );
}

const disableSchema = z.object({ password: z.string().min(1, 'Введите пароль'), code: otpCodeSchema });

function openDisableModal() {
  const id = modals.open({
    title: 'Отключить двухфакторную защиту',
    children: <DisableForm onClose={() => modals.close(id)} />
  });
}

function DisableForm({ onClose }: { onClose: () => void }) {
  const { dropSession } = useAuth();
  const [error, setError] = useState<string | null>(null);
  const form = useForm({ initialValues: { password: '', code: '' }, validate: zod4Resolver(disableSchema) });
  const disable = useMutation({
    mutationFn: (v: { password: string; code: string }) => authApi.disableTwoFactor(v.password, v.code),
    // Сервер завершает все сессии - как и при смене пароля, входим заново
    onSuccess: () => {
      onClose();
      notify.success('Защита отключена. Войдите снова');
      dropSession();
    },
    onError: e => setError(getErrorMessage(e)),
    meta: { silentError: true }
  });

  return (
    <form onSubmit={form.onSubmit(v => disable.mutate(v))}>
      <Stack gap="sm">
        <Text size="sm" c="dimmed">
          Аккаунт будет защищён только паролем. Подтвердите паролем и кодом из приложения. Все сессии завершатся.
        </Text>
        {error && (
          <Alert color="red" variant="light">
            {error}
          </Alert>
        )}
        <PasswordInput
          label="Пароль"
          autoComplete="current-password"
          data-autofocus
          {...form.getInputProps('password')}
        />
        <div>
          <Text size="sm" fw={500} mb={4}>
            Код из приложения
          </Text>
          <Center>
            <PinInput length={6} type="number" oneTimeCode {...form.getInputProps('code')} />
          </Center>
          {form.errors.code && (
            <Text size="xs" c="red" mt={4}>
              {form.errors.code}
            </Text>
          )}
        </div>
        <Group justify="flex-end" mt="sm">
          <Button variant="default" onClick={onClose}>
            Отмена
          </Button>
          <Button type="submit" color="red" loading={disable.isPending}>
            Отключить
          </Button>
        </Group>
        <Anchor size="xs" c="dimmed" href="https://www.rfc-editor.org/rfc/rfc6238" target="_blank" rel="noreferrer">
          Как работают одноразовые коды (RFC 6238)
        </Anchor>
      </Stack>
    </form>
  );
}
