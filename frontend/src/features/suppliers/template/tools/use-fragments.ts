import { useCallback, useEffect, useState } from 'react';

/** Фрагмент HTML страницы поставщика (вставлен из DevTools: Copy → Copy outerHTML) */
export interface HtmlFragment {
  id: string;
  label: string;
  content: string;
}

const KEY = (supplierId: number | string) => `ao-html-fragments:${supplierId}`;
// sessionStorage ограничен (~5 МБ): очень большие страницы не сохраняем между перезагрузками
const MAX_STORED = 2_000_000;

function load(supplierId: number | string): HtmlFragment[] {
  try {
    const raw = sessionStorage.getItem(KEY(supplierId));
    const list = raw ? (JSON.parse(raw) as HtmlFragment[]) : [];
    return Array.isArray(list) && list.length ? list : [blank(1)];
  } catch {
    return [blank(1)];
  }
}

export function blank(n: number): HtmlFragment {
  return { id: crypto.randomUUID(), label: `Страница ${n}`, content: '' };
}

/**
 * Фрагменты HTML поставщика - общие для тестера селекторов и ИИ-помощника.
 * Живут в sessionStorage вкладки: переживают переключение вкладок и перезагрузку, но не уходят на сервер.
 */
export function useHtmlFragments(supplierId: number | string) {
  const [fragments, setFragments] = useState<HtmlFragment[]>(() => load(supplierId));

  useEffect(() => {
    try {
      const raw = JSON.stringify(fragments);
      if (raw.length <= MAX_STORED) sessionStorage.setItem(KEY(supplierId), raw);
    } catch {
      /* переполнено или запрещено - живём без сохранения */
    }
  }, [fragments, supplierId]);

  const update = useCallback(
    (id: string, patch: Partial<HtmlFragment>) =>
      setFragments(list => list.map(f => (f.id === id ? { ...f, ...patch } : f))),
    []
  );
  const add = useCallback(() => {
    const f = blank(0);
    setFragments(list => [...list, { ...f, label: `Страница ${list.length + 1}` }]);
    return f.id;
  }, []);
  const remove = useCallback(
    (id: string) => setFragments(list => (list.length > 1 ? list.filter(f => f.id !== id) : [blank(1)])),
    []
  );
  return { fragments, update, add, remove };
}
export type FragmentsState = ReturnType<typeof useHtmlFragments>;
