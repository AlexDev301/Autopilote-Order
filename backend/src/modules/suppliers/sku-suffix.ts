/**
 * Приставка артикула поставщика: в нашей базе «Jam331 (OD)», у поставщика на сайте - «Jam331».
 * Приставка отделена пробелом; в настройках поставщика можно указать несколько через запятую: «(OD), OD».
 * Сравнение без учёта регистра; если артикул без приставки - возвращается как есть.
 */
export function parseSuffixes(setting: string | null | undefined): string[] {
  return (setting ?? '')
    .split(',')
    .map(s => s.trim())
    .filter(Boolean)
    // Длинные первыми: «(OD)» раньше «OD)», чтобы не отрезать часть
    .sort((a, b) => b.length - a.length);
}

export function stripSkuSuffix(sku: string | null | undefined, setting: string | null | undefined): string | null {
  if (!sku) return sku ?? null;
  const value = sku.trim();
  for (const suffix of parseSuffixes(setting)) {
    const tail = ` ${suffix}`;
    if (value.length > tail.length && value.toLowerCase().endsWith(tail.toLowerCase())) {
      return value.slice(0, -tail.length).trimEnd();
    }
  }
  return value;
}
