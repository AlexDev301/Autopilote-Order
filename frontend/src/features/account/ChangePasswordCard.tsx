import { Alert, Button, Card, Group, PasswordInput, Progress, Stack, Text, Title } from '@mantine/core';
import { useForm } from '@mantine/form';
import { IconInfoCircle } from '@tabler/icons-react';
import { useMutation } from '@tanstack/react-query';
import { zod4Resolver } from 'mantine-form-zod-resolver';
import { z } from 'zod';

import { authApi } from '@/api/services';
import { useAuth } from '@/features/auth/auth-context';
import { getFieldErrors } from '@/lib/errors';
import { notify } from '@/lib/notify';
import { passwordSchema } from '@/lib/validation';

const schema = z
  .object({
    currentPassword: z.string().min(1, 'Введите текущий пароль'),
    newPassword: passwordSchema,
    confirm: z.string()
  })
  .refine(v => v.newPassword === v.confirm, { message: 'Пароли не совпадают', path: ['confirm'] })
  .refine(v => v.newPassword !== v.currentPassword, {
    message: 'Новый пароль совпадает с текущим',
    path: ['newPassword']
  });
type Values = z.infer<typeof schema>;

/** Простая оценка сложности для подсказки (не замена серверной проверке) */
function strength(password: string): number {
  let score = 0;
  if (password.length >= 8) score += 25;
  if (password.length >= 12) score += 25;
  if (/[a-zа-я]/.test(password) && /[A-ZА-Я]/.test(password)) score += 20;
  if (/\d/.test(password)) score += 15;
  if (/[^A-Za-zА-Яа-я0-9]/.test(password)) score += 15;
  return Math.min(score, 100);
}

export function ChangePasswordCard() {
  const { dropSession } = useAuth();
  const form = useForm<Values>({
    initialValues: { currentPassword: '', newPassword: '', confirm: '' },
    validate: zod4Resolver(schema)
  });

  const change = useMutation({
    mutationFn: (v: Values) => authApi.changePassword(v.currentPassword, v.newPassword),
    onSuccess: () => {
      // Сервер завершил все сессии (украденный токен тоже перестал работать) - входим заново
      notify.success('Пароль изменён. Войдите с новым паролем');
      dropSession();
    },
    onError: e => {
      const fields = getFieldErrors(e);
      if (Object.keys(fields).length) form.setErrors(fields);
    }
  });

  const s = strength(form.values.newPassword);

  return (
    <Card>
      <Title order={3}>Смена пароля</Title>
      <Text size="sm" c="dimmed" mb="md">
        После смены вы выйдете на всех устройствах
      </Text>
      <form onSubmit={form.onSubmit(v => change.mutate(v))}>
        <Stack gap="sm">
          <PasswordInput
            label="Текущий пароль"
            autoComplete="current-password"
            {...form.getInputProps('currentPassword')}
          />
          <div>
            <PasswordInput label="Новый пароль" autoComplete="new-password" {...form.getInputProps('newPassword')} />
            {form.values.newPassword && (
              <Progress
                value={s}
                size={4}
                mt={6}
                color={s < 50 ? 'red' : s < 80 ? 'yellow' : 'teal'}
                aria-label="Сложность пароля"
              />
            )}
          </div>
          <PasswordInput
            label="Повторите новый пароль"
            autoComplete="new-password"
            {...form.getInputProps('confirm')}
          />
          <Alert variant="light" icon={<IconInfoCircle size={16} />} p="xs">
            <Text size="xs">
              Минимум 8 символов, буквы и цифры. Длинная фраза надёжнее короткого «сложного» пароля.
            </Text>
          </Alert>
          <Group justify="flex-end">
            <Button type="submit" loading={change.isPending}>
              Сменить пароль
            </Button>
          </Group>
        </Stack>
      </form>
    </Card>
  );
}
