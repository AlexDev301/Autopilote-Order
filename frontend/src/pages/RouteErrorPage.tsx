import { Button, Code, Stack, Text, Title } from '@mantine/core';
import { isRouteErrorResponse, useRouteError } from 'react-router';

/**
 * Ловит ошибки рендера и загрузки страниц (в т. ч. неудачную загрузку чанка после релиза):
 * вместо белого экрана - понятное сообщение и кнопка перезагрузки.
 */
export function RouteErrorPage() {
  const error = useRouteError();
  const message = isRouteErrorResponse(error)
    ? `${error.status} ${error.statusText}`
    : error instanceof Error
      ? error.message
      : 'Неизвестная ошибка';

  return (
    <Stack align="center" py={80} gap="sm" px="md">
      <Title order={2}>Ошибка на странице</Title>
      <Text c="dimmed" ta="center">
        Попробуйте обновить страницу. Если ошибка повторяется - сообщите разработчику текст ниже.
      </Text>
      <Code block maw={640}>
        {message}
      </Code>
      <Button onClick={() => window.location.reload()}>Обновить страницу</Button>
    </Stack>
  );
}
