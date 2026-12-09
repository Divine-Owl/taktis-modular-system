# Security review

Date: 2026-12-10. Phase 9, P9.3. Scope: authentication, session handling, route permissions, webhook verification, credentials, file serving, and rate limits.

Method: read every route under `src/app/api`, the auth, license, webhook, credential, and file modules, then fix findings and run the security and auth tests. No external scanner was used.

## Checklist

| Check | Result | Evidence |
|---|---|---|
| Every route has an explicit permission or its own signature or token | pass | route matrix below |
| No secret is returned by an API | pass | integrations return masked values; health returns license reason only |
| No secret is written to logs | pass | credential values are never logged; webhook failures log the error object only |
| Webhook HMAC is verified | pass | Meta and payment callbacks use HMAC-SHA256 with constant-time compare |
| Webhook verify tokens compare in constant time | pass, fixed | `verifyWebhookToken` now uses `timingSafeEqual` |
| Session fixation is not possible | pass, fixed | a successful login deletes the previous cookie session and issues a new token |
| Session tokens are stored hashed | pass | only SHA-256 of the token is stored |
| Cookies are httpOnly, SameSite=Lax, and secure behind TLS | pass, fixed | secure flag reads `x-forwarded-proto`, so Caddy TLS is covered |
| CSRF on cookie-authenticated writes | pass, fixed | Origin or Referer host must match Host; server actions keep the Next.js origin check |
| Login rate limit | pass, fixed | 20 attempts per minute per client address plus the existing five-failure account lockout |
| Webhook rate limit | pass, fixed | 120 requests per minute per client address per provider |
| File serving cannot inject headers or sniff a type | pass, fixed | CR/LF and quotes stripped from the filename; `X-Content-Type-Options: nosniff`; allow-list of MIME types |
| Credential encryption requires a real key in production | pass, fixed | production refuses a missing, short, or placeholder `SESSION_SECRET` |
| Read-only mode blocks writes after a failed schema check | pass | `writeGuard` is called on every cookie write route |
| Unlicensed module and add-on surfaces are absent | pass | add-on routes return 404 through `addonGate`; see G8 |

## Route matrix

| Route | Method | Identity | Permission or signature |
|---|---|---|---|
| `/api/health` | GET | public | none by design, no secret fields |
| `/api/auth/login` | POST | public | Origin check, 20/min/address, account lockout |
| `/api/auth/logout` | POST | cookie session | Origin check |
| `/api/files` | POST | cookie session | `files.write`, write guard, MIME and size limits |
| `/api/files/[id]` | GET | cookie session | `files.read` |
| `/api/integrations/[provider]` | GET | cookie session | `settings.write`, masked values |
| `/api/integrations/[provider]` | PUT, POST | cookie session | `settings.write`, write guard, Origin check |
| `/api/sales/summary` | GET | cookie session | `sales.write` through `salesAccess` |
| `/api/warehouse/stock` | GET | cookie session | `warehouse.write` through `warehouseAccess` |
| `/api/export` | GET | cookie session | `backup.run`, add-on CR-20 |
| `/api/v1/crm/broadcast` | POST | cookie session | `crm.write`, add-on CM-10, Origin check |
| `/api/v1/chatbot/webhook` | GET | public | Meta verify token, constant time |
| `/api/v1/chatbot/webhook` | POST | Meta | HMAC-SHA256 `x-hub-signature-256`, 120/min |
| `/api/v1/payments/callback` | POST | payment provider | HMAC signature, add-on SL-07, 120/min |
| `/api/v1/marketplace/ingest` | POST | marketplace | Constant-time shared token, add-on SL-11, 120/min |
| `/api/webhooks/[provider]` | POST | caller | idempotency key, 120/min, provider handler policy |

## Findings fixed

1. Login had account lockout but no per-address limit. Added a 20-per-minute window keyed by the first `x-forwarded-for` address, `x-real-ip`, or `local`. The lockout still triggers at five failures for one account.
2. Inbound webhooks had no request limit. Added a 120-per-minute window per provider and address on the Meta, payment, marketplace, and generic inbound routes.
3. Cookie-authenticated writes had no explicit Origin check. Added `checkCsrf`: an unsafe request with a mismatched Origin, a `null` Origin, or a mismatched Referer is refused with 403. Applied to login, logout, file upload, integration writes, and broadcast. Next.js keeps its own Server Action origin check for form actions.
4. The session cookie was marked secure only when the app itself saw HTTPS. Behind Caddy the app sees HTTP, so the cookie was not secure. The flag now follows `x-forwarded-proto`. Logout clears the cookie with the same rule.
5. A successful login left any previous session alive. It now deletes the presented session before issuing a new token.
6. Marketplace token comparison used `!==`. It now uses `timingSafeEqual` with a length check. The WhatsApp verify token uses the same primitive.
7. Webhook failure responses returned the internal error message. The generic inbound route and the Meta ingest path now log the error and return a code only.
8. File responses lacked `nosniff`, and the filename was only stripped of quotes. The filename now strips CR, LF, and quotes, and the response carries `X-Content-Type-Options: nosniff`.
9. Credential encryption silently fell back to a development key. In production it now throws when `SESSION_SECRET` is missing, shorter than 32 characters, or still the example placeholder.

## Accepted risks

1. The login and webhook limits are in-process sliding windows. A two-process deployment would allow twice the rate. The API key limiter has the same model. Accepted for the single-process MVP; a shared store is the upgrade path.
2. `/api/webhooks/[provider]` has no built-in signature. It is an extension point: no production handler is registered, an unknown provider returns 404, and a registered handler is responsible for its own authentication. The module webhooks use their own HMAC routes.
3. Owner-only error responses for export, payments, marketplace, and broadcast include a domain message. They do not include SQL, stack traces, or credentials. Accepted.
4. The app does not set a Content Security Policy. Caddy sets `X-Content-Type-Options`, `X-Frame-Options: DENY`, and `Referrer-Policy`. A CSP is tracked as a hardening item, not a release blocker for a self-hosted single-tenant install.
5. Server actions redirect with domain error messages in the query string. They do not carry secrets.

## Commands

Run in `docker.io/library/node:22-bookworm-slim` via Podman with `--cpus=4`.

```
npm test tests/core/security.test.ts tests/core/auth.test.ts
pass 15
fail 0
```

Exit 0. `npm run verify` is recorded in the gate G9 report.

## Sign-off

Reviewed and accepted by the release orchestrator, 2026-12-10. Items 1 and 2 of accepted risks are deployment constraints, not code defects: run one app process and register only authenticated inbound handlers.
