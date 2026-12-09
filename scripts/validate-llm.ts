import { aiConfigFromEnv, createAiPort } from '../src/core/ai/ai';
import { getCredentials } from '../src/core/integrations/credentials';
import { getDatabase } from '../src/core/db/runtime';

const PROMPT =
  'Jawab dalam JSON with exactly two keys: answer (string, one short sentence) and confidence (number 0 to 1). ' +
  'Question: apakah stok produk yang tersedia bisa dilihat di laporan?';

async function main(): Promise<void> {
  const config = aiConfigFromEnv();
  if (!config.enabled) {
    console.log('llm: disabled. Set AI_ENABLED=true to validate the gateway.');
    process.exit(2);
  }

  const sqlite = getDatabase();
  const credentials = getCredentials(sqlite, 'llm');
  if (!credentials?.apiKey) {
    console.log('llm: no api key stored for provider llm. Save one through PUT /api/integrations/llm.');
    process.exit(3);
  }

  const host = (config.baseUrl ?? 'https://api.openai.com/v1').replace(/\/$/, '');
  console.log(`llm: enabled model=${config.model ?? 'gpt-4o-mini'} base=${host} key=stored`);

  const port = createAiPort(sqlite, config);
  const started = Date.now();
  const result = await port.complete({ moduleId: 'content', prompt: PROMPT });
  const ms = Date.now() - started;

  if (!result.ok) {
    console.log(`llm: FAILED reason=${result.reason} message=${result.message} ms=${ms}`);
    process.exit(1);
  }

  console.log(`llm: ok ms=${ms} tokens_in=${result.data.tokensIn} tokens_out=${result.data.tokensOut}`);
  console.log(`llm: text=${result.data.text.replace(/\s+/g, ' ').slice(0, 400)}`);

  let parsed: unknown = null;
  try {
    parsed = JSON.parse(result.data.text);
  } catch {
    parsed = null;
  }
  if (parsed && typeof parsed === 'object') {
    const record = parsed as Record<string, unknown>;
    console.log(`llm: json answer=${typeof record.answer === 'string'} confidence=${typeof record.confidence === 'number'}`);
  } else {
    console.log('llm: json parse failed, the answer was not bare JSON');
  }
}

main().catch((error: unknown) => {
  console.log(`llm: FAILED ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
});
