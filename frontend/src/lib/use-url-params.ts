import { useCallback, useEffect, useMemo } from 'react';
import { useSearchParams } from 'react-router';

/**
 * Фильтры и страница таблицы живут в URL (?taskStatus=FAILED&page=2):
 * ссылку можно отправить коллеге, «назад» в браузере возвращает прежний фильтр,
 * а F5 не сбрасывает выбор.
 */
export function useUrlParams<K extends string>(storageKey?: string, fields?: readonly K[]) {
  const [raw, setParams] = useSearchParams();
  // Ссылка с явной выборкой имеет приоритет. При возврате через меню сразу
  // читаем сохранённую выборку, чтобы не запрашивать всю таблицу на первом кадре.
  const params = useMemo(() => {
    if (!storageKey || raw.size) return raw;
    try {
      const stored = new URLSearchParams(localStorage.getItem(storageKey) ?? '');
      return stored.size ? stored : raw;
    } catch {
      return raw;
    }
  }, [raw, storageKey]);

  const remember = useCallback(
    (next: URLSearchParams) => {
      if (!storageKey || !fields) return;
      const saved = new URLSearchParams();
      for (const field of fields) {
        const value = next.get(field);
        if (value) saved.set(field, value);
      }
      try {
        if (saved.size) localStorage.setItem(storageKey, saved.toString());
        else localStorage.removeItem(storageKey);
      } catch {
        // В браузере с отключённым хранилищем продолжают работать URL и сброс.
      }
    },
    [fields, storageKey]
  );

  useEffect(() => {
    if (!storageKey) return;
    if (raw !== params) setParams(params, { replace: true });
    else if (raw.size) remember(raw);
  }, [raw, params, remember, setParams, storageKey]);

  const get = useCallback((key: K): string | undefined => params.get(key) ?? undefined, [params]);

  /** Обновить несколько параметров; пустые значения удаляются. По умолчанию сбрасывает страницу */
  const set = useCallback(
    (patch: Partial<Record<K, string | number | boolean | null | undefined>>, opts: { resetPage?: boolean } = {}) => {
      setParams(
        prev => {
          const next = new URLSearchParams(storageKey ? params : prev);
          for (const [k, v] of Object.entries(patch)) {
            if (v === undefined || v === null || v === '') next.delete(k);
            else next.set(k, String(v));
          }
          if (opts.resetPage !== false && !('page' in patch)) next.delete('page');
          // Пустую выборку удаляем до навигации, чтобы она не восстановилась при сбросе.
          remember(next);
          return next;
        },
        { replace: true }
      );
    },
    [params, remember, setParams, storageKey]
  );

  const getNumber = useCallback(
    (key: K): number | undefined => {
      const v = params.get(key);
      const n = v ? Number(v) : NaN;
      return Number.isFinite(n) ? n : undefined;
    },
    [params]
  );

  const getBool = useCallback(
    (key: K): boolean | undefined => {
      const v = params.get(key);
      return v === 'true' ? true : v === 'false' ? false : undefined;
    },
    [params]
  );

  return { get, getNumber, getBool, set };
}

export const PAGE_SIZES = [20, 50, 100];
