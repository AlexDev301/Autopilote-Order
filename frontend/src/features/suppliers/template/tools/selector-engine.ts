/**
 * Проверка селекторов на фрагменте HTML страницы поставщика - прямо в браузере, без BAS.
 * HTML разбирается DOMParser: скрипты не выполняются, внешние ресурсы не грузятся.
 */

export type SelectorType = 'CSS' | 'XPATH';
export type ExtractMode = 'text' | 'value' | 'attr' | 'html';

export interface MatchInfo {
  /** Короткое описание элемента: tag#id.class[name] */
  label: string;
  /** Извлечённое значение (text / value / атрибут / html) */
  value: string;
  /** Элемент, вероятно, не виден (hidden, display:none, type=hidden, aria-hidden) */
  hidden: boolean;
}

export interface QueryResult {
  ok: boolean;
  error?: string;
  count: number;
  matches: MatchInfo[];
  /** Сколько видимых (BAS ищет видимые) */
  visible: number;
}

export function parseHtml(html: string): Document {
  return new DOMParser().parseFromString(html, 'text/html');
}

/** Шаблонные вставки {{...}} сервер подставляет перед отправкой BAS - такой селектор тут не проверить */
export function hasTemplateVars(selector: string) {
  return /\{\{[^}]+\}\}/.test(selector);
}

/** Найти элементы. Для XPath, вернувшего текст или атрибут, берём его родительский элемент */
export function queryAll(root: Document | Element, type: SelectorType, selector: string): Element[] {
  const doc = root.nodeType === 9 ? (root as Document) : (root.ownerDocument as Document);
  if (type === 'CSS') return Array.from(root.querySelectorAll(selector));
  // Относительный XPath внутри строки (FOR_EACH_ITEM): ./td, .//input
  const snap = doc.evaluate(selector, root, null, 7 /* ORDERED_NODE_SNAPSHOT_TYPE */, null);
  const out: Element[] = [];
  for (let i = 0; i < snap.snapshotLength; i++) {
    const n = snap.snapshotItem(i);
    if (!n) continue;
    if (n.nodeType === 1) out.push(n as Element);
    else if (n.nodeType === 2) {
      const owner = (n as Attr).ownerElement;
      if (owner) out.push(owner);
    } else if (n.parentElement) out.push(n.parentElement);
  }
  return out;
}

const norm = (s: string | null | undefined) => (s ?? '').replace(/\s+/g, ' ').trim();

export function describe(el: Element) {
  const id = el.id ? `#${el.id}` : '';
  const cls = Array.from(el.classList)
    .slice(0, 3)
    .map(c => `.${c}`)
    .join('');
  const name = el.getAttribute('name') ? `[name="${el.getAttribute('name')}"]` : '';
  return `${el.tagName.toLowerCase()}${id}${cls}${name}`;
}

export function isProbablyHidden(el: Element) {
  if (el.tagName === 'INPUT' && (el as HTMLInputElement).type === 'hidden') return true;
  return Boolean(
    el.closest(
      '[hidden], [aria-hidden="true"], [style*="display:none"], [style*="display: none"], [style*="visibility:hidden"], [style*="visibility: hidden"], template'
    )
  );
}

export function extract(el: Element, mode: ExtractMode, attr?: string): string {
  if (mode === 'html') return el.outerHTML.length > 400 ? `${el.outerHTML.slice(0, 400)}…` : el.outerHTML;
  if (mode === 'attr') return el.getAttribute(attr ?? '') ?? '';
  if (mode === 'value') {
    if (el.tagName === 'SELECT') {
      const sel =
        (el as HTMLSelectElement).querySelector('option[selected]') ??
        (el as HTMLSelectElement).querySelector('option');
      return sel?.getAttribute('value') ?? norm(sel?.textContent);
    }
    if (el.tagName === 'TEXTAREA') return el.textContent ?? '';
    if (el.hasAttribute('value')) return el.getAttribute('value') ?? '';
    return norm(el.textContent);
  }
  // text: для полей ввода - value (BAS READ читает value у input)
  if (el.tagName === 'INPUT') return el.getAttribute('value') ?? '';
  return norm(el.textContent);
}

export function runQuery(
  root: Document | Element,
  type: SelectorType,
  selector: string,
  mode: ExtractMode = 'text',
  attr?: string
): QueryResult {
  if (!selector.trim()) return { ok: false, error: 'Пустой селектор', count: 0, matches: [], visible: 0 };
  if (hasTemplateVars(selector)) {
    return {
      ok: false,
      error: 'В селекторе есть {{...}} - значение подставит сервис, здесь не проверить',
      count: 0,
      matches: [],
      visible: 0
    };
  }
  try {
    const els = queryAll(root, type, selector);
    const matches = els.map(el => ({
      label: describe(el),
      value: extract(el, mode, attr),
      hidden: isProbablyHidden(el)
    }));
    return { ok: true, count: els.length, matches, visible: matches.filter(m => !m.hidden).length };
  } catch (e) {
    return {
      ok: false,
      error: `Ошибка в селекторе: ${e instanceof Error ? e.message : String(e)}`,
      count: 0,
      matches: [],
      visible: 0
    };
  }
}

// ── Генерация селекторов для выбранного элемента ───────────────────────────

/** Сгенерированные / нестабильные значения: хэши, длинные цифры, css-in-js */
export function looksGenerated(v: string) {
  return (
    /\d{4,}/.test(v) ||
    /^(css|sc|jss|emotion|styled|mui|chakra|svelte|ng-|ember|_)[-_]?[a-z0-9]{3,}/i.test(v) ||
    /^[a-z]{1,3}[A-Z0-9][a-zA-Z0-9]{4,}$/.test(v) ||
    /[a-f0-9]{6,}/i.test(v.replace(/[-_]/g, '')) ||
    /^(react|radix|headlessui|downshift|rc)[-_]/i.test(v) ||
    /^:r[0-9a-z]+:$/.test(v)
  );
}

const cssEscape = (v: string) =>
  typeof CSS !== 'undefined' && CSS.escape ? CSS.escape(v) : v.replace(/([^a-zA-Z0-9_-])/g, '\\$1');
const attrVal = (v: string) => v.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
const xpathLiteral = (v: string) =>
  !v.includes("'") ? `'${v}'` : !v.includes('"') ? `"${v}"` : `concat('${v.split("'").join(`', "'", '`)}')`;

export interface SelectorSuggestion {
  type: SelectorType;
  selector: string;
  /** Почему этот селектор надёжный / чем рискован */
  note: string;
  count: number;
  /** Рискованный: сгенерированный id/name или путь по вёрстке */
  risky: boolean;
}

const STABLE_ATTRS = [
  'data-testid',
  'data-test',
  'data-qa',
  'data-cy',
  'data-name',
  'data-field',
  'data-id',
  'data-role',
  'aria-label',
  'placeholder',
  'title',
  'alt',
  'for',
  'autocomplete'
];

function countIn(doc: Document, type: SelectorType, selector: string) {
  try {
    return queryAll(doc, type, selector).length;
  } catch {
    return -1;
  }
}

/** Самый короткий уникальный CSS-путь от ближайшего «якоря» (id / name / data-*) */
function cssPath(el: Element, doc: Document): string | null {
  const parts: string[] = [];
  let cur: Element | null = el;
  for (let depth = 0; cur && cur.tagName !== 'HTML' && depth < 6; depth++) {
    const tag = cur.tagName.toLowerCase();
    let part = tag;
    if (cur.id && !looksGenerated(cur.id)) {
      parts.unshift(`#${cssEscape(cur.id)}`);
      const sel = parts.join(' > ');
      return countIn(doc, 'CSS', sel) === 1 ? sel : null;
    }
    const stableCls = Array.from(cur.classList)
      .filter(c => !looksGenerated(c))
      .slice(0, 2);
    if (stableCls.length) part += stableCls.map(c => `.${cssEscape(c)}`).join('');
    const parent: Element | null = cur.parentElement;
    if (parent) {
      const same = Array.from(parent.children).filter(c => c.tagName === cur!.tagName);
      if (same.length > 1 && !stableCls.length) part += `:nth-of-type(${same.indexOf(cur) + 1})`;
    }
    parts.unshift(part);
    const sel = parts.join(' > ');
    if (countIn(doc, 'CSS', sel) === 1) return sel;
    cur = parent;
  }
  return null;
}

/**
 * Варианты селекторов для элемента, от самых надёжных. В каждом - сколько элементов он находит в документе
 * (нужен ровно 1). Генерация по документу, где лежит элемент; doc - тот же HTML (может быть копия из DOMParser).
 */
export function suggestSelectors(el: Element, doc: Document = el.ownerDocument): SelectorSuggestion[] {
  const out: SelectorSuggestion[] = [];
  const tag = el.tagName.toLowerCase();
  const add = (type: SelectorType, selector: string, note: string, risky = false) => {
    if (out.some(o => o.selector === selector)) return;
    out.push({ type, selector, note, count: countIn(doc, type, selector), risky });
  };

  if (el.id)
    add(
      'CSS',
      `#${cssEscape(el.id)}`,
      looksGenerated(el.id) ? 'id похож на сгенерированный - может меняться' : 'по id',
      looksGenerated(el.id)
    );
  const name = el.getAttribute('name');
  if (name)
    add(
      'CSS',
      `${tag}[name="${attrVal(name)}"]`,
      looksGenerated(name) ? 'name похож на сгенерированный' : 'по name - надёжно для полей формы',
      looksGenerated(name)
    );
  for (const a of STABLE_ATTRS) {
    const v = el.getAttribute(a);
    if (v && v.length <= 80 && !looksGenerated(v)) add('CSS', `${tag}[${a}="${attrVal(v)}"]`, `по атрибуту ${a}`);
  }
  const type = el.getAttribute('type');
  if (tag === 'input' && type && name)
    add('CSS', `input[type="${attrVal(type)}"][name="${attrVal(name)}"]`, 'по type и name');

  // Кнопки и ссылки - по видимому тексту (XPath)
  const text = norm(el.textContent);
  if (
    text &&
    text.length <= 60 &&
    ['button', 'a', 'label', 'span', 'li', 'option', 'div'].includes(tag) &&
    el.children.length <= 2
  ) {
    add(
      'XPATH',
      `//${tag}[normalize-space()=${xpathLiteral(text)}]`,
      'по тексту - не зависит от вёрстки, но меняется при смене надписи'
    );
    if (text.length > 20)
      add('XPATH', `//${tag}[contains(normalize-space(), ${xpathLiteral(text.slice(0, 20))})]`, 'по началу текста');
  }

  const stableCls = Array.from(el.classList).filter(c => !looksGenerated(c));
  if (stableCls.length) {
    add('CSS', `${tag}.${stableCls.slice(0, 2).map(cssEscape).join('.')}`, 'по классам');
  }
  // Внутри формы / контейнера с id
  const anchor = el.parentElement?.closest('[id], form[name], form[action]');
  if (anchor && name) {
    const a =
      anchor.id && !looksGenerated(anchor.id)
        ? `#${cssEscape(anchor.id)}`
        : anchor.getAttribute('name')
          ? `form[name="${attrVal(anchor.getAttribute('name')!)}"]`
          : null;
    if (a) add('CSS', `${a} ${tag}[name="${attrVal(name)}"]`, 'по name внутри формы - если таких полей несколько');
  }
  const path = cssPath(el, doc);
  if (path) add('CSS', path, 'путь от ближайшего якоря - ломается при смене вёрстки', true);

  // Сначала уникальные надёжные, потом уникальные рискованные, потом остальные; внутри - по порядку надёжности
  const rank = (x: SelectorSuggestion) => (x.count === 1 ? 0 : 2) + (x.risky ? 1 : 0);
  return out
    .map((x, i) => ({ x, i }))
    .sort((a, b) => rank(a.x) - rank(b.x) || a.i - b.i)
    .map(({ x }) => x);
}

// ── Проверка шаблона целиком ──────────────────────────────────────────────

export interface TemplateSelectorRef {
  /** Страница → шаг (→ вложенный шаг) */
  where: string;
  action: string;
  type: SelectorType;
  selector: string;
  /** Список (COUNT, FOR_EACH_ITEM, VERIFY_CART, check COUNT) - нормально, если элементов несколько */
  multi: boolean;
  /** Селектор ищется внутри строки (вложенный шаг FOR_EACH_ITEM, *Selector в VERIFY_CART) */
  relative: boolean;
  required: boolean;
}

type AnyStep = {
  name?: string;
  action?: string;
  selectorType?: SelectorType;
  selector?: string;
  required?: boolean;
  options?: Record<string, unknown>;
  steps?: AnyStep[];
};

/** Все селекторы шаблона (или шагов/окон из ответа помощника) - для проверки на HTML */
export function collectSelectors(json: unknown): TemplateSelectorRef[] {
  const out: TemplateSelectorRef[] = [];
  const walk = (steps: AnyStep[], where: string, relative: boolean) => {
    for (const s of steps) {
      const at = `${where}${where ? ' → ' : ''}${s.name ?? s.action ?? 'шаг'}`;
      const type = s.selectorType ?? 'CSS';
      const multi = ['COUNT', 'FOR_EACH_ITEM', 'VERIFY_CART'].includes(s.action ?? '');
      if (s.selector)
        out.push({
          where: at,
          action: s.action ?? '',
          type,
          selector: s.selector,
          multi,
          relative,
          required: s.required !== false
        });
      const o = s.options ?? {};
      // Проверка успеха шага (options.expect): элемент часто уже на следующей странице - шаг необязательный
      const exp = o.expect as { selector?: string; selectorType?: SelectorType; type?: string } | undefined;
      if (exp?.selector) {
        out.push({
          where: `${at} (проверка успеха)`,
          action: `expect ${exp.type ?? ''}`.trim(),
          type: exp.selectorType ?? 'CSS',
          selector: exp.selector,
          multi: true,
          relative,
          required: false
        });
      }
      const check = o.check as { selector?: string; selectorType?: SelectorType; type?: string } | undefined;
      if (check?.selector) {
        out.push({
          where: `${at} (проверка)`,
          action: `check ${check.type ?? ''}`.trim(),
          type: check.selectorType ?? 'CSS',
          selector: check.selector,
          multi: true,
          relative,
          required: false
        });
      }
      for (const k of ['matchSelector', 'skuSelector', 'nameSelector', 'qtySelector']) {
        if (typeof o[k] === 'string')
          out.push({
            where: `${at} (${k})`,
            action: k,
            type: 'CSS',
            selector: o[k],
            multi: true,
            relative: true,
            required: false
          });
      }
      if (s.steps?.length) walk(s.steps, at, relative || s.action === 'FOR_EACH_ITEM');
    }
  };
  const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
  const popups = (list: unknown[]) => {
    for (const p of list as {
      name?: string;
      selector?: string;
      selectorType?: SelectorType;
      closeSelector?: string;
    }[]) {
      if (p.selector)
        out.push({
          where: `Окно «${p.name ?? ''}»`,
          action: 'popup',
          type: p.selectorType ?? 'CSS',
          selector: p.selector,
          multi: false,
          relative: false,
          required: false
        });
      if (p.closeSelector)
        out.push({
          where: `Окно «${p.name ?? ''}» → закрыть`,
          action: 'popup',
          type: 'CSS',
          selector: p.closeSelector,
          multi: false,
          relative: false,
          required: false
        });
    }
  };
  if (isObj(json) && Array.isArray(json.forms)) {
    for (const f of json.forms as { name?: string; steps?: AnyStep[] }[])
      walk(f.steps ?? [], f.name ?? 'Страница', false);
    if (Array.isArray(json.popups)) popups(json.popups);
  } else if (Array.isArray(json)) {
    if (json.every(x => isObj(x) && ('closeSelector' in x || 'closeKey' in x) && !('action' in x))) popups(json);
    else walk(json as AnyStep[], '', false);
  } else if (isObj(json)) {
    if (('closeSelector' in json || 'closeKey' in json) && !('action' in json)) popups([json]);
    else if ('action' in json) walk([json as AnyStep], '', false);
    else if (typeof json.selector === 'string') {
      out.push({
        where: 'Селектор',
        action: '',
        type: (json.selectorType as SelectorType) ?? 'CSS',
        selector: json.selector,
        multi: false,
        relative: false,
        required: true
      });
    }
  }
  return out;
}

export type CheckStatus = 'ok' | 'missing' | 'many' | 'hidden' | 'skip' | 'error';
export interface SelectorCheck extends TemplateSelectorRef {
  status: CheckStatus;
  count: number;
  message: string;
}

/** Проверить селекторы на документе. Относительные (внутри строки) ищутся по всему документу - достаточно, что они есть */
export function checkSelectors(doc: Document, refs: TemplateSelectorRef[]): SelectorCheck[] {
  return refs.map(r => {
    if (hasTemplateVars(r.selector)) return { ...r, status: 'skip', count: 0, message: 'с {{...}} - подставит сервис' };
    let sel = r.selector;
    // Относительный XPath (./x) внутри строки - ищем по всему документу как .//x
    if (r.type === 'XPATH' && sel.startsWith('./')) sel = `/${sel.slice(1)}`;
    const q = runQuery(doc, r.type, sel);
    if (!q.ok) return { ...r, status: 'error', count: 0, message: q.error ?? 'ошибка' };
    if (q.count === 0)
      return {
        ...r,
        status: 'missing',
        count: 0,
        message: r.required ? 'не найден' : 'не найден (шаг необязательный)'
      };
    if (q.visible === 0) return { ...r, status: 'hidden', count: q.count, message: 'найден, но скрыт' };
    if (q.visible > 1 && !r.multi && !r.relative)
      return { ...r, status: 'many', count: q.visible, message: `найдено ${q.visible} - исполнитель возьмёт первый` };
    return {
      ...r,
      status: 'ok',
      count: q.visible,
      message: r.multi || r.relative ? `найдено ${q.visible}` : 'ровно 1'
    };
  });
}
