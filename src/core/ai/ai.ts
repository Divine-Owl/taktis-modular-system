import type Database from 'better-sqlite3';
import type { AiPort } from '../ports/ai';
import { fail, ok, type PortResult } from '../ports/result';
import { getCredentials } from '../integrations/credentials';
import { withTx } from '../db/tx';

export const SYSTEM_PROMPT =
  'You are TAKTIS, an assistant for an Indonesian small business. Answer in Bahasa Indonesia, be brief, and never invent stock, prices, or order status.';

export interface AiConfig {
  enabled: boolean;
  model?: string;
  baseUrl?: string;
  timeoutMs?: number;
  maxTokens?: number;
}

/** AI is off unless AI_ENABLED=true. No config row, no default key. */
export function aiConfigFromEnv(env: Record<string, string | undefined> = process.env): AiConfig {
  return {
    enabled: env.AI_ENABLED === 'true',
    model: env.AI_MODEL,
    baseUrl: env.AI_BASE_URL,
    timeoutMs: env.AI_TIMEOUT_MS ? Number(env.AI_TIMEOUT_MS) : undefined,
  };
}

export interface AiDeps {
  fetchImpl?: typeof fetch;
  now?: () => Date;
}

interface ChatResponse {
  choices?: Array<{ message?: { content?: string } }>;
  usage?: { prompt_tokens?: number; completion_tokens?: number };
}

function tableExists(sqlite: Database.Database, name: string): boolean {
  const row = sqlite.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE type = 'table' AND name = ?").get(name) as {
    n: number;
  };
  return row.n > 0;
}

/** Disabled by default. The API key comes from the credential store, never from the caller. */
export function createAiPort(sqlite: Database.Database, config: AiConfig, deps: AiDeps = {}): AiPort {
  const fetchImpl = deps.fetchImpl ?? fetch;
  const clock = deps.now ?? (() => new Date());

  return {
    async complete(input) {
      if (!config.enabled) return fail('disabled', 'ai gateway is disabled');

      const credentials = getCredentials(sqlite, 'llm');
      const apiKey = credentials?.apiKey;
      if (!apiKey) return fail('unavailable', 'no api key configured');

      const model = config.model ?? 'gpt-4o-mini';
      const baseUrl = (config.baseUrl ?? 'https://api.openai.com/v1').replace(/\/$/, '');
      const started = Date.now();
      const timeoutMs = input.timeoutMs ?? config.timeoutMs ?? 15_000;
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);

      try {
        const response = await fetchImpl(`${baseUrl}/chat/completions`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', authorization: `Bearer ${apiKey}` },
          signal: controller.signal,
          body: JSON.stringify({
            model,
            max_tokens: input.maxTokens ?? config.maxTokens ?? 400,
            messages: [
              { role: 'system', content: SYSTEM_PROMPT },
              { role: 'user', content: input.prompt },
            ],
          }),
        });

        if (!response.ok) return fail('unavailable', `provider returned ${response.status}`);
        const payload = (await response.json()) as ChatResponse;
        const text = payload.choices?.[0]?.message?.content ?? '';
        const tokensIn = payload.usage?.prompt_tokens ?? 0;
        const tokensOut = payload.usage?.completion_tokens ?? 0;

        if (tableExists(sqlite, 'core_ai_usage')) {
          withTx(sqlite, (tx) => {
            tx.sqlite
              .prepare(
                'INSERT INTO core_ai_usage (id, module_id, tokens_in, tokens_out, duration_ms, created_at) VALUES (?, ?, ?, ?, ?, ?)',
              )
              .run(
                crypto.randomUUID(),
                input.moduleId,
                tokensIn,
                tokensOut,
                Date.now() - started,
                clock().toISOString(),
              );
          });
        }

        return ok({ text, tokensIn, tokensOut });
      } catch (error) {
        if (error instanceof Error && (error.name === 'AbortError' || error.name === 'TimeoutError')) {
          return fail('unavailable', 'timeout');
        }
        return fail('unavailable', error instanceof Error ? error.message : 'ai call failed');
      } finally {
        clearTimeout(timer);
      }
    },
  };
}

export function aiUsageCount(sqlite: Database.Database): number {
  if (!tableExists(sqlite, 'core_ai_usage')) return 0;
  return (sqlite.prepare('SELECT COUNT(*) AS n FROM core_ai_usage').get() as { n: number }).n;
}
