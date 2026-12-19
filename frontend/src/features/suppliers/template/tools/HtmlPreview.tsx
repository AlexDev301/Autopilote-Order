import { useEffect, useRef, useState } from 'react';

import { queryAll, type SelectorType } from './selector-engine';

/**
 * Превью фрагмента HTML поставщика. iframe с sandbox без allow-scripts: скрипты страницы не выполняются,
 * формы не отправляются; CSP запрещает внешние загрузки (картинки, шрифты, стили по ссылкам).
 * allow-same-origin нужен только панели - чтобы подсветить найденное и выбрать элемент мышью.
 */
const HEAD = `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:">
<style>
  [data-ao-hl] { outline: 2px solid #fa5252 !important; outline-offset: 1px; background-color: rgba(250, 82, 82, .08) !important; }
  [data-ao-hover] { outline: 2px dashed #228be6 !important; outline-offset: 1px; cursor: crosshair !important; }
  body { font-family: system-ui, sans-serif; font-size: 14px; }
</style>`;

interface Props {
  html: string;
  /** Подсветить элементы этого селектора */
  highlight: { type: SelectorType; selector: string } | null;
  /** Режим выбора элемента мышью */
  picking: boolean;
  onPick: (el: Element) => void;
  height?: number;
}

export function HtmlPreview({ html, highlight, picking, onPick, height = 420 }: Props) {
  const ref = useRef<HTMLIFrameElement>(null);
  const [loaded, setLoaded] = useState(0);
  const pickRef = useRef({ picking, onPick });
  // Актуальные picking / onPick для обработчиков внутри iframe (их ставим один раз на загрузку)
  useEffect(() => {
    pickRef.current = { picking, onPick };
  }, [picking, onPick]);

  const doc = () => ref.current?.contentDocument ?? null;

  // Клики в превью: никогда не переходить по ссылкам; в режиме выбора - выбрать элемент
  useEffect(() => {
    const d = doc();
    if (!d) return;
    let hovered: Element | null = null;
    const over = (e: Event) => {
      if (!pickRef.current.picking) return;
      hovered?.removeAttribute('data-ao-hover');
      hovered = e.target as Element;
      hovered.setAttribute?.('data-ao-hover', '');
    };
    const out = () => {
      hovered?.removeAttribute('data-ao-hover');
      hovered = null;
    };
    const click = (e: Event) => {
      e.preventDefault();
      e.stopPropagation();
      if (!pickRef.current.picking) return;
      const el = e.target as Element;
      el.removeAttribute('data-ao-hover');
      pickRef.current.onPick(el);
    };
    d.addEventListener('mouseover', over, true);
    d.addEventListener('mouseout', out, true);
    d.addEventListener('click', click, true);
    return () => {
      d.removeEventListener('mouseover', over, true);
      d.removeEventListener('mouseout', out, true);
      d.removeEventListener('click', click, true);
    };
  }, [loaded]);

  // Подсветка найденного
  useEffect(() => {
    const d = doc();
    if (!d?.body) return;
    d.querySelectorAll('[data-ao-hl]').forEach(e => e.removeAttribute('data-ao-hl'));
    if (!highlight?.selector.trim() || highlight.selector.includes('{{')) return;
    try {
      const els = queryAll(d, highlight.type, highlight.selector);
      els.forEach(e => e.setAttribute('data-ao-hl', ''));
      els[0]?.scrollIntoView({ block: 'center', behavior: 'smooth' });
    } catch {
      /* неверный селектор - ошибку покажет тестер */
    }
  }, [highlight?.type, highlight?.selector, loaded]);

  return (
    <iframe
      ref={ref}
      title="Превью HTML поставщика"
      sandbox="allow-same-origin"
      srcDoc={`<!doctype html><html><head>${HEAD}</head><body>${html}</body></html>`}
      onLoad={() => setLoaded(n => n + 1)}
      style={{
        width: '100%',
        height,
        border: '1px solid var(--mantine-color-default-border)',
        borderRadius: 'var(--mantine-radius-sm)',
        background: 'white',
        cursor: picking ? 'crosshair' : undefined
      }}
    />
  );
}
