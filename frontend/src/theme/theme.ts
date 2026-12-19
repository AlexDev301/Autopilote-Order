import {
  ActionIcon,
  Badge,
  Button,
  Card,
  Anchor,
  createTheme,
  Drawer,
  Input,
  type MantineColorsTuple,
  Menu,
  Modal,
  NavLink,
  Notification,
  Paper,
  Popover,
  SegmentedControl,
  Table,
  Tooltip,
  virtualColor
} from '@mantine/core';

/**
 * Фирменная палитра - графит, как буквы логотипа.
 * В светлой теме основные кнопки почти чёрные, в тёмной - почти белые: для этого две палитры
 * (ink и её «негатив» paper), а brand - виртуальный цвет, который выбирает нужную по схеме.
 * Так primaryShade остаётся обычным (6) и красные/зелёные бейджи в тёмной теме не бледнеют.
 */
const ink: MantineColorsTuple = [
  '#f4f4f5',
  '#e4e4e7',
  '#d4d4d8',
  '#a1a1aa',
  '#71717a',
  '#52525b',
  '#3f3f46',
  '#27272a',
  '#18181b',
  '#0f0f11'
];

const paper: MantineColorsTuple = [
  '#18181b',
  '#27272a',
  '#3f3f46',
  '#52525b',
  '#a1a1aa',
  '#d4d4d8',
  '#ededef',
  '#f7f7f8',
  '#fafafa',
  '#ffffff'
];

/** Красный из логотипа - только точечные акценты (активный пункт меню, знак), не для кнопок */
const accent: MantineColorsTuple = [
  '#ffe9ea',
  '#ffd1d3',
  '#fba1a4',
  '#f76d72',
  '#f34148',
  '#f1262d',
  '#e10f17',
  '#c8000b',
  '#b30009',
  '#9c0005'
];

/** Тёмная схема: нейтральный графит без синего оттенка */
const dark: MantineColorsTuple = [
  '#d4d4d8',
  '#a1a1aa',
  '#7c7c85',
  '#52525b',
  '#3a3a40',
  '#2a2a2f',
  '#1e1e22',
  '#161618',
  '#101012',
  '#0a0a0b'
];

export const theme = createTheme({
  primaryColor: 'brand',
  primaryShade: { light: 7, dark: 6 },
  colors: {
    ink,
    paper,
    accent,
    dark,
    brand: virtualColor({ name: 'brand', light: 'ink', dark: 'paper' })
  },
  // Автоконтраст: текст на цветных кнопках/бейджах сам становится тёмным или светлым
  autoContrast: true,
  defaultRadius: 'md',
  cursorType: 'pointer',
  fontFamily: "'Inter Variable', Inter, system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif",
  fontFamilyMonospace: "'JetBrains Mono', ui-monospace, SFMono-Regular, Menlo, Consolas, monospace",
  headings: {
    fontFamily: "'Inter Variable', Inter, system-ui, sans-serif",
    fontWeight: '650',
    sizes: {
      h1: { fontSize: '1.75rem', lineHeight: '1.25' },
      h2: { fontSize: '1.375rem', lineHeight: '1.3' },
      h3: { fontSize: '1.125rem', lineHeight: '1.35' }
    }
  },
  shadows: {
    xs: '0 1px 2px rgb(16 18 40 / 0.06)',
    sm: '0 1px 3px rgb(16 18 40 / 0.07), 0 1px 2px rgb(16 18 40 / 0.04)',
    md: '0 6px 16px -4px rgb(16 18 40 / 0.10), 0 2px 6px -2px rgb(16 18 40 / 0.06)',
    lg: '0 16px 32px -8px rgb(16 18 40 / 0.16)',
    xl: '0 24px 48px -12px rgb(16 18 40 / 0.22)'
  },
  other: {
    // Ширина бокового меню; используется в AppLayout
    navbarWidth: 260
  },
  components: {
    // Подсказка (description) - под полем, а не между подписью и полем: тогда поля в одном ряду
    // всегда на одной высоте, есть у соседа подсказка или нет
    InputWrapper: Input.Wrapper.extend({
      defaultProps: { inputWrapperOrder: ['label', 'input', 'description', 'error'] }
    }),
    Anchor: Anchor.extend({ defaultProps: { underline: 'hover', fw: 500 } }),
    Button: Button.extend({ defaultProps: { radius: 'md' } }),
    ActionIcon: ActionIcon.extend({ defaultProps: { variant: 'subtle', radius: 'md' } }),
    Badge: Badge.extend({
      defaultProps: { variant: 'light', radius: 'sm' },
      styles: { root: { textTransform: 'none', fontWeight: 600 } }
    }),
    Card: Card.extend({ defaultProps: { withBorder: true, radius: 'lg', padding: 'lg', shadow: 'xs' } }),
    Paper: Paper.extend({ defaultProps: { radius: 'lg' } }),
    Modal: Modal.extend({
      defaultProps: {
        radius: 'lg',
        centered: true,
        overlayProps: { backgroundOpacity: 0.45, blur: 4 },
        transitionProps: { transition: 'pop', duration: 160 }
      },
      styles: { title: { fontWeight: 650, fontSize: 'var(--mantine-font-size-lg)' } }
    }),
    Drawer: Drawer.extend({
      defaultProps: { overlayProps: { backgroundOpacity: 0.4, blur: 3 } },
      styles: { title: { fontWeight: 650, fontSize: 'var(--mantine-font-size-lg)' } }
    }),
    Input: Input.extend({ defaultProps: { radius: 'md' } }),
    Menu: Menu.extend({ defaultProps: { radius: 'md', shadow: 'lg', withinPortal: true } }),
    Popover: Popover.extend({ defaultProps: { radius: 'md', shadow: 'lg' } }),
    Tooltip: Tooltip.extend({ defaultProps: { withArrow: true, openDelay: 250, radius: 'sm' } }),
    NavLink: NavLink.extend({
      defaultProps: { variant: 'light' },
      styles: { root: { borderRadius: 'var(--mantine-radius-md)' } }
    }),
    Notification: Notification.extend({ defaultProps: { radius: 'md', withBorder: true } }),
    SegmentedControl: SegmentedControl.extend({ defaultProps: { radius: 'md' } }),
    Table: Table.extend({ defaultProps: { verticalSpacing: 'sm', highlightOnHover: true } })
  }
});
