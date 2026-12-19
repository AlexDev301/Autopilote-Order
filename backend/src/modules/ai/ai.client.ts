import { env } from '@/config/env';
import { HttpError } from '@/shared/errors/http-error';

/**
 * Клиент LLM для ИИ-помощника шаблонов. Без SDK: два формата API через fetch.
 *  - anthropic: POST {base}/v1/messages (Claude)
 *  - openai:    POST {base}/chat/completions (OpenAI и совместимые: OpenRouter, vLLM, LM Studio)
 */

export type ChatMessage = { role: 'user' | 'assistant'; content: string };

export interface CompletionResult {
  text: string;
  model: string;
  usage: { inputTokens: number; outputTokens: number };
  /** Ответ обрезан по лимиту токенов */
  truncated: boolean;
}

export const DEFAULT_ANTHROPIC_MODEL = 'claude-sonnet-5-5';

export function isConfigured() {
  return Boolean(env.AI_API_KEY);
}

export function modelName() {
  return env.AI_MODEL ?? (env.AI_PROVIDER === 'anthropic' ? DEFAULT_ANTHROPIC_MODEL : '');
}

function baseUrl() {
  const def = env.AI_PROVIDER === 'anthropic' ? 'https://api.anthropic.com' : 'https://api.openai.com/v1';
  return (env.AI_BASE_URL ?? def).replace(/\/+$/, '');
}

async function post(url: string, headers: Record<string, string>, body: unknown) {
  let res: Response;
  try {
    res = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...headers },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(env.AI_TIMEOUT_MS)
    });
  } catch (err) {
    const timeout = err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError');
    throw HttpError.badGateway(timeout ? 'ИИ не ответил вовремя, попробуйте ещё раз' : 'Нет связи с ИИ-провайдером');
  }
  const text = await res.text();
  let json: unknown = null;
  try {
    json = JSON.parse(text);
  } catch {
    /* не JSON - покажем как есть */
  }
  if (!res.ok) {
    const msg =
      (json as { error?: { message?: string } } | null)?.error?.message ??
      (typeof (json as { error?: unknown } | null)?.error === 'string' ? String((json as { error: string }).error) : text.slice(0, 300));
    // 401/403 - ключ; 429 - лимит провайдера; остальное - сбой провайдера
    if (res.status === 401 || res.status === 403) throw HttpError.badGateway(`ИИ-провайдер отклонил ключ (AI_API_KEY): ${msg}`);
    if (res.status === 429) throw HttpError.tooManyRequests(`Лимит ИИ-провайдера: ${msg}`);
    throw HttpError.badGateway(`Ошибка ИИ-провайдера (${res.status}): ${msg}`);
  }
  return json;
}

export async function complete(input: { system: string; messages: ChatMessage[]; maxTokens?: number }): Promise<CompletionResult> {
  if (!isConfigured()) throw HttpError.serviceUnavailable('ИИ-помощник выключен: задайте AI_API_KEY в .env сервера');
  const maxTokens = input.maxTokens ?? env.AI_MAX_TOKENS;
  const model = modelName();

  if (env.AI_PROVIDER === 'anthropic') {
    const data = (await post(
      `${baseUrl()}/v1/messages`,
      { 'x-api-key': env.AI_API_KEY!, 'anthropic-version': '2023-06-01' },
      { model, max_tokens: maxTokens, system: input.system, messages: input.messages }
    )) as {
      model?: string;
      content?: { type: string; text?: string }[];
      stop_reason?: string;
      usage?: { input_tokens?: number; output_tokens?: number };
    };
    return {
      text: (data.content ?? []).filter(c => c.type === 'text').map(c => c.text ?? '').join(''),
      model: data.model ?? model,
      usage: { inputTokens: data.usage?.input_tokens ?? 0, outputTokens: data.usage?.output_tokens ?? 0 },
      truncated: data.stop_reason === 'max_tokens'
    };
  }

  const data = (await post(
    `${baseUrl()}/chat/completions`,
    { authorization: `Bearer ${env.AI_API_KEY!}` },
    { model, max_tokens: maxTokens, messages: [{ role: 'system', content: input.system }, ...input.messages] }
  )) as {
    model?: string;
    choices?: { message?: { content?: string }; finish_reason?: string }[];
    usage?: { prompt_tokens?: number; completion_tokens?: number };
  };
  const choice = data.choices?.[0];
  return {
    text: choice?.message?.content ?? '',
    model: data.model ?? model,
    usage: { inputTokens: data.usage?.prompt_tokens ?? 0, outputTokens: data.usage?.completion_tokens ?? 0 },
    truncated: choice?.finish_reason === 'length'
  };
}
