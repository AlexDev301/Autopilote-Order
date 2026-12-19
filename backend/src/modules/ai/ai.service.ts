import { z } from 'zod';
import { env } from '@/config/env';
import { prisma } from '@/lib/prisma';
import * as settings from '@/modules/settings/settings.service';
import { popupSchema, saveTemplateSchema, stepSchema, templateVariantSchema } from '@/modules/templates/templates.schema';
import * as templates from '@/modules/templates/templates.service';
import { HttpError } from '@/shared/errors/http-error';
import { type ChatMessage, complete, isConfigured, modelName } from './ai.client';
import { buildSystemPrompt } from './template-prompt';

export const assistSchema = z.object({
  supplierId: z.int().positive(),
  variant: templateVariantSchema.default('ALWAYS'),
  // История диалога: последнее сообщение - от пользователя
  messages: z
    .array(z.object({ role: z.enum(['user', 'assistant']), content: z.string().min(1).max(100_000) }))
    .min(1)
    .max(40)
    .refine(m => m.at(-1)?.role === 'user', 'Последнее сообщение должно быть от пользователя'),
  // Фрагменты HTML страниц поставщика (из тестера селекторов / вставленные в чат)
  html: z
    .array(z.object({ label: z.string().trim().max(120).default('Фрагмент'), content: z.string().max(2_000_000) }))
    .max(10)
    .default([]),
  // Черновик из редактора (если отличается от сохранённого) - помощник правит его, а не активную версию
  draft: z.string().max(500_000).optional()
});
export type AssistDto = z.infer<typeof assistSchema>;

export type BlockKind = 'template' | 'steps' | 'step' | 'popups' | 'selector' | 'other';
export interface JsonBlock {
  index: number;
  kind: BlockKind;
  json: string;
  valid: boolean;
  errors: string[];
}

// ── Лимит запросов на пользователя (в памяти процесса: деньги на API, не безопасность) ──
const hits = new Map<number, number[]>();
function rateLimit(userId: number) {
  const now = Date.now();
  const list = (hits.get(userId) ?? []).filter(t => now - t < 3_600_000);
  if (list.length >= env.AI_RATE_PER_HOUR) {
    throw HttpError.tooManyRequests(`Лимит ИИ-помощника: ${env.AI_RATE_PER_HOUR} запросов в час. Попробуйте позже`);
  }
  list.push(now);
  hits.set(userId, list);
}
/** Для тестов */
export function resetRateLimit() {
  hits.clear();
}

/** HTML для модели: без скриптов, стилей, svg, комментариев и base64 - меньше токенов, только разметка */
export function cleanHtml(html: string) {
  return html
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<(script|style|noscript|template)\b[\s\S]*?<\/\1>/gi, '')
    .replace(/<svg\b[\s\S]*?<\/svg>/gi, '<svg/>')
    .replace(/\s(?:src|href|srcset)="data:[^"]{100,}"/gi, ' src="data:…"')
    .replace(/\sstyle="[^"]{200,}"/gi, '')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n\s*\n+/g, '\n')
    .trim();
}

function htmlMessage(html: AssistDto['html']) {
  if (!html.length) return '';
  let budget = env.AI_MAX_HTML_CHARS;
  const parts: string[] = [];
  for (const h of html) {
    const clean = cleanHtml(h.content);
    if (!clean || budget <= 0) continue;
    const cut = clean.length > budget;
    const text = cut ? clean.slice(0, budget) : clean;
    budget -= text.length;
    parts.push(`### ${h.label}${cut ? ' (обрезано по лимиту)' : ''}\n\`\`\`html\n${text}\n\`\`\``);
  }
  return parts.length ? `HTML страниц поставщика:\n\n${parts.join('\n\n')}` : '';
}

/** JSON-блоки из ответа модели */
export function extractJsonBlocks(text: string) {
  const out: { raw: string; start: number }[] = [];
  const re = /```(?:json|JSON)?\s*\n([\s\S]*?)```/g;
  for (const m of text.matchAll(re)) {
    const raw = m[1]!.trim();
    if (raw.startsWith('{') || raw.startsWith('[')) out.push({ raw, start: m.index ?? 0 });
  }
  return out;
}

const issuesOf = (e: z.ZodError) => e.issues.slice(0, 15).map(i => `${i.path.join('.') || '(корень)'}: ${i.message}`);

/** Что это за JSON и проходит ли он проверки сервера */
export function checkBlock(raw: string, index: number): JsonBlock {
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch (e) {
    return { index, kind: 'other', json: raw, valid: false, errors: [`Невалидный JSON: ${e instanceof Error ? e.message : String(e)}`] };
  }
  const json = JSON.stringify(data, null, 2);
  const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
  const isPopup = (v: unknown) => isObj(v) && ('closeSelector' in v || 'closeKey' in v) && !('action' in v);

  if (isObj(data) && Array.isArray(data.forms)) {
    const r = saveTemplateSchema.safeParse(data);
    if (!r.success) return { index, kind: 'template', json, valid: false, errors: issuesOf(r.error) };
    const sem = templates.semanticErrors(r.data);
    return { index, kind: 'template', json, valid: sem.length === 0, errors: sem };
  }
  if (Array.isArray(data) && data.length && data.every(isPopup)) {
    const r = z.array(popupSchema).safeParse(data);
    return { index, kind: 'popups', json, valid: r.success, errors: r.success ? [] : issuesOf(r.error) };
  }
  if (isPopup(data)) {
    const r = popupSchema.safeParse(data);
    return { index, kind: 'popups', json, valid: r.success, errors: r.success ? [] : issuesOf(r.error) };
  }
  if (Array.isArray(data) && data.length && data.every(v => isObj(v) && 'action' in v)) {
    const r = z.array(stepSchema).safeParse(data);
    return { index, kind: 'steps', json, valid: r.success, errors: r.success ? [] : issuesOf(r.error) };
  }
  if (isObj(data) && 'action' in data) {
    const r = stepSchema.safeParse(data);
    return { index, kind: 'step', json, valid: r.success, errors: r.success ? [] : issuesOf(r.error) };
  }
  if (isObj(data) && typeof data.selector === 'string') return { index, kind: 'selector', json, valid: true, errors: [] };
  return { index, kind: 'other', json, valid: true, errors: [] };
}

async function context(dto: AssistDto) {
  const supplier = await prisma.supplier.findUnique({ where: { id: dto.supplierId } });
  if (!supplier) throw HttpError.notFound('Supplier not found');
  const [active, groups, delivery, payment] = await Promise.all([
    templates.getActive(dto.supplierId, dto.variant),
    settings.get('methodGroups'),
    prisma.deliveryMethod.findMany({ select: { crmId: true, name: true }, orderBy: { crmId: 'asc' }, take: 100 }),
    prisma.paymentMethod.findMany({ select: { crmId: true, name: true }, orderBy: { crmId: 'asc' }, take: 100 })
  ]);
  // Черновик из редактора важнее сохранённой версии: пользователь правит именно его
  let current: unknown = null;
  if (dto.draft) {
    try {
      current = JSON.parse(dto.draft);
    } catch {
      current = dto.draft;
    }
  } else if (active.template) {
    current = stripIds(active.template);
  }
  return buildSystemPrompt({
    supplier: {
      name: supplier.name,
      siteUrl: supplier.siteUrl,
      loginUrl: supplier.loginUrl,
      ttnMode: supplier.ttnMode,
      ttnFileRequired: supplier.ttnFileRequired,
      paymentMode: supplier.paymentMode,
      trackBalance: supplier.trackBalance,
      skuSuffix: supplier.skuSuffix
    },
    variant: dto.variant,
    methodGroups: groups,
    deliveryMethods: delivery.filter((d): d is { crmId: number; name: string } => d.crmId !== null),
    paymentMethods: payment.filter((p): p is { crmId: number; name: string } => p.crmId !== null),
    currentTemplate: current
  });
}

/** Шаблон из БД → JSON как в редакторе: без id, служебных полей и пустых значений */
function stripIds(v: unknown): unknown {
  const DROP = new Set(['id', 'parentId', 'supplierId', 'supplierTemplateId', 'supplierFormId', 'sortOrder', 'createdAt', 'createdById', 'isActive', 'version']);
  if (Array.isArray(v)) return v.map(stripIds);
  if (v && typeof v === 'object') {
    return Object.fromEntries(
      Object.entries(v as Record<string, unknown>)
        .filter(([k, x]) => !DROP.has(k) && x !== null && !(Array.isArray(x) && x.length === 0 && k !== 'forms'))
        .map(([k, x]) => [k, stripIds(x)])
    );
  }
  return v;
}

const sumUsage = (a: { inputTokens: number; outputTokens: number }, b: { inputTokens: number; outputTokens: number }) => ({
  inputTokens: a.inputTokens + b.inputTokens,
  outputTokens: a.outputTokens + b.outputTokens
});

/**
 * Запрос к помощнику. HTML прикладывается к последнему сообщению пользователя.
 * JSON из ответа проверяется схемой шаблона; есть ошибки - один круг исправления (модели отправляются ошибки сервера).
 */
export async function assist(dto: AssistDto, userId: number) {
  rateLimit(userId);
  const system = await context(dto);
  const html = htmlMessage(dto.html);
  const messages: ChatMessage[] = dto.messages.map((m, i) =>
    i === dto.messages.length - 1 && html ? { role: m.role, content: `${m.content}\n\n${html}` } : { role: m.role, content: m.content }
  );

  let result = await complete({ system, messages });
  let blocks = extractJsonBlocks(result.text).map((b, i) => checkBlock(b.raw, i));
  let usage = result.usage;
  let repaired = false;

  const broken = blocks.filter(b => !b.valid);
  if (broken.length && !result.truncated) {
    const fix = await complete({
      system,
      messages: [
        ...messages,
        { role: 'assistant', content: result.text },
        {
          role: 'user',
          content:
            'Сервер проверил JSON из твоего ответа и нашёл ошибки:\n' +
            broken.map(b => `Блок ${b.index + 1} (${b.kind}):\n- ${b.errors.join('\n- ')}`).join('\n\n') +
            '\n\nИсправь их и дай ответ заново целиком (то же объяснение и исправленный JSON). Не упоминай, что это исправление.'
        }
      ]
    });
    usage = sumUsage(usage, fix.usage);
    const fixedBlocks = extractJsonBlocks(fix.text).map((b, i) => checkBlock(b.raw, i));
    // Берём исправленный ответ, если в нём не больше ошибок
    if (fixedBlocks.length && fixedBlocks.filter(b => !b.valid).length <= broken.length) {
      result = { ...fix, usage };
      blocks = fixedBlocks;
      repaired = true;
    }
  }

  return {
    reply: result.text,
    blocks,
    repaired,
    truncated: result.truncated,
    model: result.model,
    usage
  };
}

export function status() {
  return { enabled: isConfigured(), provider: env.AI_PROVIDER, model: modelName() };
}
