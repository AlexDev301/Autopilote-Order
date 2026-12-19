import type { SVGProps } from 'react';

/** Фирменный красный - черта в «A» */
export const BRAND_RED = '#E10F17';

interface LogoMarkProps extends Omit<SVGProps<SVGSVGElement>, 'color'> {
  /** Высота знака; ширина считается по пропорциям (≈ 2,05 × высота) */
  height?: number;
  /** Цвет «A» и «O». По умолчанию - цвет текста: в тёмной теме знак светлый */
  color?: string;
}

/**
 * Знак AO - векторная копия логотипа.
 * Буквы рисуются currentColor, поэтому подстраиваются под тему; красная черта постоянна.
 */
export function LogoMark({ height = 32, color = 'currentColor', ...rest }: LogoMarkProps) {
  return (
    <svg
      viewBox="160 380 900 440"
      height={height}
      width={(height * 900) / 440}
      role="img"
      aria-label="AutoOrder"
      style={{ color, display: 'block', flexShrink: 0 }}
      {...rest}
    >
      {/* «A» без перекладины */}
      <path d="M168 800 L415 390 L693 800 L587 800 L417 540 L260 800 Z" fill="currentColor" />
      {/* Красная черта */}
      <path d="M384 653 L468 653 L371 800 L291 800 Z" fill={BRAND_RED} />
      {/* «O»: кольцо через fill-rule evenodd */}
      <path
        fillRule="evenodd"
        fill="currentColor"
        d="M835 386 a216 216 0 1 0 0.01 0 Z M835 458 a145 145 0 1 1 -0.01 0 Z"
      />
    </svg>
  );
}
