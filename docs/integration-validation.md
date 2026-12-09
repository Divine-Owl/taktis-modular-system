# Integration validation

Date: 2026-12-10
Environment: Podman, `node:22-bookworm-slim`, `--cpus=4`, throwaway database

This file records live provider calls. A provider stays listed as unverified in
`docs/release-notes.md` until it appears here with evidence.

## LLM gateway, Groq

| Field | Value |
| :--- | :--- |
| Provider | Groq, OpenAI-compatible endpoint |
| Base URL | `https://api.groq.com/openai/v1` |
| Model | `openai/gpt-oss-120b` |
| Config | `AI_ENABLED=true`, `AI_MODEL`, `AI_BASE_URL` |
| Credential | stored through `scripts/set-credential.ts`, encrypted in `core_integrations` |
| Result | ok, 880 ms, 147 tokens in, 137 tokens out |
| Reply | `{"answer": "Ya, stok produk yang tersedia dapat dilihat di laporan.", "confidence": 0.96}` |
| JSON contract | answer is a string, confidence is a number, no prose around the JSON |
| Usage log | one row in `core_ai_usage` with module `content` |
| Secret at rest | the stored credential does not contain the key in plaintext |

Command:

```
podman run --rm --cpus=4 --userns=keep-id -v "$PWD:/app:Z" -w /app \
  -e DATABASE_URL=/tmp/llmtest/taktis.db \
  -e SESSION_SECRET=<random> \
  -e AI_ENABLED=true -e AI_MODEL=openai/gpt-oss-120b \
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
  Only one successful call was made.
- Provider failover. `AI_BASE_URL` points at one endpoint.
