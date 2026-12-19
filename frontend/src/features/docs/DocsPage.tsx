import { Box, Button, Card, Grid, Group, Skeleton, Tabs, TableOfContents, Text } from '@mantine/core';
import { IconBook, IconBook2, IconCode, IconListDetails, IconTemplate } from '@tabler/icons-react';
import { useQuery } from '@tanstack/react-query';
import { Link, useSearchParams } from 'react-router';

import { qk } from '@/api/query-keys';
import { templatesApi } from '@/api/services';
import { PageHeader, QueryError } from '@/components/ui';
import { TemplateReference } from '@/features/suppliers/template/TemplateReference';

import { CodeBlock, P, Tip } from './doc-ui';
import { TemplateGuide } from './TemplateGuide';
import { TEMPLATE_EXAMPLE_JSON } from './template-example';

const TABS = ['guide', 'example', 'reference'] as const;
type Tab = (typeof TABS)[number];

export default function DocsPage() {
  const [params, setParams] = useSearchParams();
  const tab: Tab = TABS.includes(params.get('tab') as Tab) ? (params.get('tab') as Tab) : 'guide';

  return (
    <>
      <PageHeader
        title="Документация"
        description="Как настроить шаблоны поставщиков: страницы, шаги, селекторы, всплывающие окна"
        icon={IconBook}
        actions={
          <Button component={Link} to="/suppliers" variant="default" leftSection={<IconTemplate size={16} />}>
            К поставщикам
          </Button>
        }
      />
      <Tabs
        value={tab}
        onChange={v => setParams(v && v !== 'guide' ? { tab: v } : {}, { replace: true })}
        keepMounted={false}
      >
        <Tabs.List mb="lg">
          <Tabs.Tab value="guide" leftSection={<IconBook2 size={16} />}>
            Шаблоны поставщиков
          </Tabs.Tab>
          <Tabs.Tab value="example" leftSection={<IconCode size={16} />}>
            Пример шаблона
          </Tabs.Tab>
          <Tabs.Tab value="reference" leftSection={<IconListDetails size={16} />}>
            Справочник значений
          </Tabs.Tab>
        </Tabs.List>

        <Tabs.Panel value="guide">
          <Grid gap="xl">
            <Grid.Col span={{ base: 12, lg: 9 }}>
              <Card id="docs-content" px={{ base: 'md', md: 'xl' }} pb="xl">
                {/* Первый заголовок без верхнего отступа */}
                <Box mt={-40}>
                  <TemplateGuide />
                </Box>
              </Card>
            </Grid.Col>
            <Grid.Col span={{ lg: 3 }} visibleFrom="lg">
              <Box pos="sticky" top={84}>
                <Text size="xs" fw={600} c="dimmed" tt="uppercase" lts={0.5} mb="xs">
                  Содержание
                </Text>
                <TableOfContents
                  size="sm"
                  radius="sm"
                  variant="light"
                  minDepthToOffset={2}
                  depthOffset={16}
                  scrollSpyOptions={{ selector: '#docs-content h2, #docs-content h3', offset: 90 }}
                  getControlProps={({ data }) => ({
                    // window.scrollTo, а не scrollIntoView: тот прокручивает и обёртки, сдвигая фиксированную шапку
                    onClick: () =>
                      window.scrollTo({
                        top: data.getNode().getBoundingClientRect().top + window.scrollY - 80,
                        behavior: 'smooth'
                      }),
                    children: data.value
                  })}
                />
              </Box>
            </Grid.Col>
          </Grid>
        </Tabs.Panel>

        <Tabs.Panel value="example">
          <Card>
            <P>
              Шаблон со всеми возможностями: вход, поиск, карточка товара с выбором варианта и количеством, оформление
              для обоих способов отправки (через условия), загрузка PDF ТТН, цена продажи по строкам товаров, номер
              заказа и ТТН поставщика, три вида всплывающих окон. Скопируйте его во вкладку «Редактор» шаблона
              поставщика и замените селекторы на реальные.
            </P>
            <Tip>
              В редакторе нового варианта шаблона этот пример можно выбрать сразу: «Начать с» → «Полный пример из
              документации».
            </Tip>
            <CodeBlock code={TEMPLATE_EXAMPLE_JSON} maxHeight={640} />
          </Card>
        </Tabs.Panel>

        <Tabs.Panel value="reference">
          <Reference />
        </Tabs.Panel>
      </Tabs>
    </>
  );
}

/** Справочник берётся с сервера (GET /templates/meta) - всегда совпадает с тем, что принимает бэкенд */
function Reference() {
  const meta = useQuery({ queryKey: qk.templatesMeta, queryFn: templatesApi.meta, staleTime: Infinity });
  if (meta.isPending) return <Skeleton h={400} radius="lg" />;
  if (meta.isError) return <QueryError error={meta.error} onRetry={() => void meta.refetch()} />;
  return (
    <>
      <Group mb="md">
        <Text size="sm" c="dimmed">
          Список берётся с сервера - это ровно те значения, которые принимает конструктор шаблонов.
        </Text>
      </Group>
      <TemplateReference meta={meta.data} />
    </>
  );
}
