import { useComputedColorScheme } from '@mantine/core';

export function LogoMark({ height = 32, dark = false }: { height?: number; dark?: boolean }) {
  const scheme = useComputedColorScheme('light');
  return (
    <img
      src={dark || scheme === 'dark' ? '/ao-dark.svg' : '/ao-light.svg'}
      alt="Autopilote Order"
      width={Math.round((height * 1060) / 568)}
      height={height}
      style={{ display: 'block', flexShrink: 0 }}
    />
  );
}
