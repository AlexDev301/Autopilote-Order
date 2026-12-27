import {
  Alert,
  Anchor,
  Box,
  Button,
  Center,
  Group,
  Paper,
  PasswordInput,
  PinInput,
  Stack,
  Text,
  TextInput,
  ThemeIcon,
  Title
} from '@mantine/core';
import { useForm } from '@mantine/form';
import { IconAlertCircle, IconArrowLeft, IconShieldLock } from '@tabler/icons-react';
import { zod4Resolver } from 'mantine-form-zod-resolver';
import { useState } from 'react';
import { z } from 'zod';

import { LogoMark } from '@/components/brand/LogoMark';
import { getErrorMessage, getHttpStatus } from '@/lib/errors';

import { useAuth } from './auth-context';
import classes from './LoginPage.module.css';

const loginSchema = z.object({
  login: z.string().trim().min(3, 'Введите email или логин'),
  password: z.string().min(1, 'Введите пароль')
});

/** Вход в два шага: логин/пароль → (если включена 2FA) код из приложения */
export function LoginPage() {
  const [challenge, setChallenge] = useState<string | null>(null);

  return (
    <div className={classes.wrapper}>
      <aside className={classes.brand}>
        <Stack gap="xl" maw={420}>
          <Group gap="md">
            <LogoMark height={44} dark />
            <Text fw={750} fz={22} c="white">
              Autopilote Order
            </Text>
          </Group>
          <Title order={1} c="white" fz={34} lh={1.15}>
            Заказы у поставщиков - на автопилоте
          </Title>
          <Text c="rgba(255,255,255,0.78)">
            Заявки из SalesDrive попадают в очередь, исполнитель оформляет их у поставщиков, ТТН возвращаются в CRM.
            Здесь - контроль, настройки и разбор ошибок.
          </Text>
        </Stack>
      </aside>

      <Center component="main" className={classes.formSide}>
        <Paper w="100%" maw={400} p="xl" withBorder shadow="md">
          {/* На узких экранах левой панели нет - показываем знак над формой */}
          <Box hiddenFrom="md" mb="lg">
            <Group gap="sm">
              <LogoMark height={36} />
              <Text fw={750}>Autopilote Order</Text>
            </Group>
          </Box>
          {challenge ? (
            <TwoFactorStep challengeToken={challenge} onBack={() => setChallenge(null)} />
          ) : (
            <PasswordStep onTwoFactor={setChallenge} />
          )}
        </Paper>
      </Center>
    </div>
  );
}

function PasswordStep({ onTwoFactor }: { onTwoFactor: (token: string) => void }) {
  const { login } = useAuth();
  const [error, setError] = useState<string | null>(null);
  const form = useForm({
    mode: 'uncontrolled',
    initialValues: { login: '', password: '' },
    validate: zod4Resolver(loginSchema)
  });

  const submit = form.onSubmit(async values => {
    setError(null);
    try {
      const result = await login(values.login.trim(), values.password);
      if (result.kind === 'two-factor') onTwoFactor(result.challengeToken);
      // При успехе GuestOnly сам перенаправит на исходную страницу
    } catch (e) {
      setError(getErrorMessage(e));
    }
  });

  return (
    <form onSubmit={submit} noValidate>
      <Stack gap="md">
        <div>
          <Title order={2}>Вход</Title>
          <Text size="sm" c="dimmed" mt={4}>
            Используйте email или логин
          </Text>
        </div>
        {error && (
          <Alert color="red" variant="light" icon={<IconAlertCircle size={18} />}>
            {error}
          </Alert>
        )}
        <TextInput
          label="Email или логин"
          autoComplete="username"
          autoFocus
          key={form.key('login')}
          {...form.getInputProps('login')}
        />
        <PasswordInput
          label="Пароль"
          autoComplete="current-password"
          key={form.key('password')}
          {...form.getInputProps('password')}
        />
        <Button type="submit" size="md" fullWidth loading={form.submitting}>
          Войти
        </Button>
      </Stack>
    </form>
  );
}

function TwoFactorStep({ challengeToken, onBack }: { challengeToken: string; onBack: () => void }) {
  const { verifyTwoFactor } = useAuth();
  const [code, setCode] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  async function submit(value: string) {
    if (!/^\d{6}$/.test(value) || loading) return;
    setLoading(true);
    setError(null);
    try {
      await verifyTwoFactor(challengeToken, value);
    } catch (e) {
      // 401 с истёкшим challenge - проще начать заново, чем гадать
      const status = getHttpStatus(e);
      setError(status === 401 || status === 400 ? getErrorMessage(e, 'Неверный код') : getErrorMessage(e));
      setCode('');
      setLoading(false);
    }
  }

  return (
    <Stack gap="md">
      <Group gap="sm">
        <ThemeIcon size={40} radius="md" variant="light">
          <IconShieldLock size={22} />
        </ThemeIcon>
        <div>
          <Title order={2}>Код подтверждения</Title>
          <Text size="sm" c="dimmed">
            6 цифр из приложения-аутентификатора
          </Text>
        </div>
      </Group>
      {error && (
        <Alert color="red" variant="light" icon={<IconAlertCircle size={18} />}>
          {error}
        </Alert>
      )}
      <Box>
        <PinInput
          length={6}
          type="number"
          oneTimeCode
          autoFocus
          size="lg"
          value={code}
          onChange={setCode}
          onComplete={v => void submit(v)}
          disabled={loading}
          aria-label="Код подтверждения"
          styles={{ root: { justifyContent: 'center' } }}
        />
      </Box>
      <Button size="md" fullWidth loading={loading} disabled={code.length !== 6} onClick={() => void submit(code)}>
        Подтвердить
      </Button>
      <Anchor component="button" type="button" size="sm" c="dimmed" onClick={onBack}>
        <Group gap={4} justify="center">
          <IconArrowLeft size={14} /> Войти под другим пользователем
        </Group>
      </Anchor>
    </Stack>
  );
}
