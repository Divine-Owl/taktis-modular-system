# Integration validation

Date: 2026-12-10
Environment: Podman, `node:22-bookworm-slim`, `--cpus=4`, throwaway database

This file records live provider calls. A provider stays listed as unverified in
`docs/release-notes.md` until it appears here with evidence.

## LLM gateway, Groq free tier

| Field | Value |
| :--- | :--- |
| Provider | Groq, OpenAI-compatible endpoint |
| Base URL | `https://api.groq.com/openai/v1` |
| Model | `openai/gpt-oss-20b` |
| Free tier limits | 30 requests per minute, 1,000 per day, 8,000 tokens per minute |
| Config | `AI_ENABLED=true`, `AI_MODEL=openai/gpt-oss-20b`, `AI_BASE_URL=https://api.groq.com/openai/v1` |
| Credential | stored through `scripts/set-credential.ts`, encrypted in `core_integrations` |
| Runs | 3 of 3 passed the JSON contract |
| Latency | 710 ms, 801 ms, 921 ms |
| Tokens | 145 in on every call; 54, 142, and 166 out |
| Reply | `{"answer":"siap","confidence":0.9}` on every call |
| Usage log | one `core_ai_usage` row per call |
| Secret at rest | the stored credential does not contain the key in plaintext |

`openai/gpt-oss-20b` is the default recommendation for this deployment: free
tier, 1,000 tokens per second, and reliable bare-JSON output. `openai/gpt-oss-120b`
also passed once, but it is slower on the same limits and costs more on a paid
plan.

The validation prompt is deliberately deterministic: the model must return
exactly `answer` set to `"siap"` and `confidence` set to `0.9`. The check fails
the run on any prose around the JSON or any other value, which is the same shape
the chatbot and caption parsers require. An earlier version asked a business
question, which validated the shape but let the model guess at facts it cannot
know. The deterministic prompt removes that ambiguity.

Command:

```
podman run --rm --cpus=4 --userns=keep-id -v "$PWD:/app:Z" -w /app \
  -e DATABASE_URL=/tmp/llmtest/taktis.db \
  -e SESSION_SECRET=<random> \
  -e AI_ENABLED=true -e AI_MODEL=openai/gpt-oss-20b \
  -e AI_BASE_URL=https://api.groq.com/openai/v1 \
  docker.io/library/node:22-bookworm-slim bash -c '
    node --import tsx scripts/migrate.ts &&
    node --import tsx scripts/set-credential.ts llm /tmp/groq.json &&
    node --import tsx scripts/validate-llm.ts'
```

The run used a throwaway database, so the key never entered the deployed
database. The key used for this run was shared in a chat transcript and must be
rotated in the Groq console. Rotate it, then store the replacement with
`scripts/set-credential.ts` on the real install.

## What this did not validate

- The license gate on CR-14, CT-08, and CB-09. The validation called the AI port
  directly; the add-on gate needs a signed license.
- The chatbot and caption flows end to end. They run on the same port, but no
  conversation or caption draft was generated against the live provider.
- Streaming, retries, and rate-limit handling against a provider that throttles.
  Only short calls were made, well under the 8,000 token minute.
- Provider failover. `AI_BASE_URL` points at one endpoint.
- Every other provider: Meta WhatsApp, payment gateway, marketplace, and social
  publishing remain local fakes.
