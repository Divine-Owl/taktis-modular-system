# TAKTIS 0.1.0 release notes

Date: 2026-12-10
Commit: this commit
Node: 22 (`.nvmrc`), image `node:22-bookworm-slim`

## What this release is

TAKTIS Modular System 0.1.0 is the first runnable build of the modular ERP for
small Indonesian retail and manufacturing businesses. One deployment serves one
business. Core is mandatory and carries the shell, auth, catalog, parties,
settings, events, jobs, alerts, and integrations. Six business modules are
installed on top from a manifest: Warehouse, Production, Sales, Content, CRM,
and Chatbot.

Every module owns its tables and its features. A module that is not installed
does not run its migrations and its nav entry and routes are absent, not hidden.
Modules talk to each other only through Core ports, which is enforced by
`npm run boundaries`.

## Scope shipped

92 features are classified in `docs/05-scope-truncation.md`. This build
implements the 72 MVP features, and the 11 add-on features behind a signed
license. The 9 LATER features are not in the code or the schema.

| Module | MVP (KEEP + SIMPLIFY) | Add-on, built and gated |
| :--- | :--- | :--- |
| Core (CR) | 18 | CR-14 AI usage log, CR-20 full export |
| Warehouse (WH) | 11 | none |
| Production (PR) | 7 | PR-06 batch costing |
| Sales (SL) | 10 | SL-07 gateway, SL-09 returns, SL-11 marketplace |
| Content (CT) | 6 | CT-05 publish, CT-06 retry, CT-08 captions |
| CRM (CM) | 10 | CM-10 broadcast |
| Chatbot (CB) | 10 | CB-09 LLM answers |
| **Total** | **72** | **11** |

Not built: WH-12 expiry tracking, PR-09 stage attachments, PR-10 machine
timers, PR-11 multi-BOM versioning, SL-13 partial shipment, CT-09 post metrics,
CT-11 multi-account scheduling, CT-12 UTM tagging, CB-10 voice notes.

Add-ons are compiled into the image and disabled by default. Without a valid
license the base modules still run, `/api/health` reports `status: degraded`
with `license.reason: missing`, every add-on surface returns 404, and the
database stays writable (ADR-015).

## Database

25 migration files across seven roots. Each module records its own version:

| Root | Files | Schema version |
| :--- | :--- | :--- |
| core | 7 | 7 |
| warehouse | 2 | 2 |
| production | 3 | 3 |
| sales | 6 | 6 |
| content | 2 | 2 |
| crm | 2 | 2 |
| chatbot | 3 | 3 |

`scripts/migrate.ts` installs each module in dependency order and writes
`core_module_installs`, so a boot reports what it installed and refuses a module
whose requirements are missing. The container runs migrations before `node
server.js`.

## Deployment

- Multi-stage image on `node:22-bookworm-slim`, standalone Next output, runs as
  uid and gid 10001, `/data` volume, healthcheck on `/api/health`.
- `docker-compose.yml` runs the app and Caddy. Caddy terminates TLS and adds
  `X-Content-Type-Options`, `X-Frame-Options`, `Referrer-Policy`, and HSTS.
- `scripts/install.sh` creates `.env`, generates `SESSION_SECRET`, builds,
  starts, and polls health. `TAKTIS_BUILD_CPUS` bounds the build with
  `podman build --cpu-quota`.
- `scripts/upgrade.sh --license <path>` validates the license envelope, backs up
  the database, installs the license, rebuilds, and reports applied migrations.
  Both scripts have `--dry-run`.
- `CADDY_HTTP_PORT` and `CADDY_HTTPS_PORT` default to 80 and 443 and exist for
  rootless Podman hosts that cannot bind low ports.
- Operator guide: `docs/runbook.md`.

## Verification

All commands ran in Podman with `--cpus=4`.

| Check | Command | Result |
| :--- | :--- | :--- |
| Ladder | `npm run verify` | exit 0: deps, typecheck, boundaries, test, build |
| Test suite | `npm test` | 447 tests, 447 pass, 0 fail |
| Module boundaries | `npm run boundaries` | 219 files, 0 violations |
| Gate suite | `npm run gate:g8` | 48 tests, 48 pass, 0 fail, covers G1 to G8 |
| Docs audit | `npm run audit:docs` | 22 events, 17 ports, 71 tables, 227 feature ids, 14 parse checks, 0 violations |
| Container | `podman build` and `podman run` | image builds; container runs as uid 10001; 16 base migrations applied; 6 modules installed; health 200 |
| Clean host install | `TAKTIS_BUILD_CPUS=4 bash scripts/install.sh` | exit 0 on a fresh volume and fresh `.env`; health 200 through Caddy over HTTPS |
| Signed license | `scripts/license-issue.ts` then restart | health reports `license.valid: true`; 9 add-on migrations applied; add-on routes answer 401/403/400 instead of 404 |
| Backup and restore | `scripts/backup.ts`, `scripts/restore.ts` in the container | backup wrote db and manifest; restore produced 62 tables, 16 migrations, 6 installs |
| Pilot | `npx tsx scripts/pilot.ts` | 13 of 13 business-day steps pass on a fresh database |
| Load, full target | `npx tsx scripts/load.ts --full` | 1,400 calls, 0 failures, 0 `SQLITE_BUSY`, every path under threshold |
| Live LLM call | `npx tsx scripts/validate-llm.ts` | Groq free tier, `openai/gpt-oss-20b`, 3 of 3 calls returned the exact JSON contract, 710 to 921 ms |

Load numbers at 50 users, 10,000 products, 50,000 orders, 100,000 movements,
10 concurrent workers:

| Path | p50 | p95 | Threshold |
| :--- | :--- | :--- | :--- |
| `catalog.products.list` | 5.51 ms | 9.91 ms | 300 ms |
| `sales.orders.list` | 5.53 ms | 10.38 ms | 300 ms |
| `warehouse.stock.list` | 26.69 ms | 46.28 ms | 300 ms |
| `warehouse.movements.history` | 0.67 ms | 1.16 ms | 300 ms |
| `sales.summary` | 71.65 ms | 124.97 ms | 300 ms |
| `sales.order.confirm` | 5.73 ms | 7.84 ms | 800 ms |

Details: `docs/performance.md`, `docs/pilot.md`, `docs/audit-final.md`,
`docs/security-review.md`, and `docs/superpowers/plans/gates/g0.md` to `g9.md`.

## Security posture

- Sessions use an HMAC-signed cookie, `secure` when `x-forwarded-proto` is
  https, and `SESSION_SECRET` is required in production.
- Tokens and license signatures are compared in constant time.
- State-changing requests check the origin header.
- In-process token-bucket rate limits guard login, webhook, and reply paths.
- Webhook responses never echo internal error messages.
- Uploads are checked against an allowlist and served with `nosniff`.
- Files are served through the app, not by path traversal on the volume.

Accepted risks are listed in `docs/security-review.md`.

## Known limitations

1. Only the LLM gateway has been called live. It passed against Groq on the
   free tier; details are in `docs/integration-validation.md`. Meta WhatsApp,
   payment gateway, marketplace, and social publishing are still exercised
   through local fakes only.
2. No browser end-to-end test and no screenshots. Pages compile and server
   routes are tested, but no form was clicked in a browser.
3. No physical barcode scanner was tested. Barcode input is plain text.
4. Rate limits are per process, not shared. Two app replicas double the budget.
5. No HTTP-mode load run. Load numbers are measured in-process at the service
   layer, without JSON serialization or network.
6. No restore drill against a real production volume. Restore is verified by
   row counts into a second file.
7. The license public key in `src/core/license/public-key.ts` is a real
   operator key generated on 2026-12-10. The private half is held outside the
   repository. Installation, renewal, and rotation are in
   `docs/licenses/README.md`.
8. CSV import, CSV export, and the receipt print path are tested as functions,
   not as printed pages.
9. The dashboard is fixed per-module cards and quick actions with no computed
   KPIs, which is a deliberate CR-16 boundary, not a gap.

## Upgrade notes

This is the first release, so there is no earlier version to migrate from. For
future releases:

1. Back up first: `scripts/backup.ts` writes a consistent database copy plus a
   manifest with a checksum.
2. Run `bash scripts/upgrade.sh --license ./license.json --dry-run`, then run it
   without `--dry-run`.
3. Migrations are additive and versioned per module. A failed migration puts the
   database in read-only mode (`schema_read_only`, HTTP 403) and only uid 0 can
   lift it, with an audit row.

## Open issues

None are known to break the shipped workflows. The limitations above are the
follow-up list, ordered by risk: live provider validation, browser end-to-end
coverage, a shared rate-limit store if the app ever runs more than one replica,
and a real restore drill.
