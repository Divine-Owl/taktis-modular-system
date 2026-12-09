# TAKTIS Core: Phase 1 implementation plan

Source of truth: `docs/00-architecture.md`, `docs/02-integrations.md`,
`docs/modules/03-core.md`, and `docs/superpowers/plans/2026-12-09-taktis-mvp-orchestration.md`.
This file expands the package list in section 4 of that plan into steps. It does
not replace it: if they disagree, the orchestration plan wins and this file is
corrected at gate G0.

Every package ends with the same two commands, run in the Podman Node 22 image
with `--cpus=4`:

```
npm test <the package test file>
npm run typecheck
```

## Standing rules

1. A port implementation joins the caller's transaction. It never calls `BEGIN`
   or `COMMIT`, and it never opens a second connection.
2. Every table has `id TEXT PRIMARY KEY` holding a UUIDv4, and `created_at TEXT`
   holding an ISO-8601 UTC string with milliseconds.
3. Money columns are `INTEGER` and hold whole rupiah.
4. Any async work that could exceed a few milliseconds runs outside `withTx`.
5. The generated registry is edited only by `scripts/generate-registry.ts`.
6. A package that finds a frozen interface wrong stops and reports; it does not
   change the interface.

---

## P1.1 Database client, transaction handle, pragmas

Spec: `docs/00-architecture.md` section 6, `docs/04-decisions.md` ADR-020 items 1-3.

Files: `src/core/db/client.ts`, `src/core/db/tx.ts`, `tests/core/db.test.ts`.

Steps:

1. `openDatabase(path)` returns a `better-sqlite3` handle with `journal_mode = WAL`,
   `busy_timeout = 5000`, `foreign_keys = ON`, `synchronous = NORMAL`.
2. `withTx(fn)` opens `BEGIN IMMEDIATE` at depth 0, reuses the outer handle at
   depth greater than 0, and commits or rolls back at depth 0 only.
3. The `Tx` value carries `id`, `depth`, and the sqlite handle, matching
   `src/core/ports/tx.ts` exactly.
4. A thrown error rolls back every write made at any depth of that root
   transaction.
5. A second connection blocks on `busy_timeout` rather than throwing
   `SQLITE_BUSY` immediately.

Tests: pragmas read back; nested `withTx` shares one transaction; rollback on
throw; two concurrent writers serialize.

Exit: `npm test tests/core/db.test.ts`.

## P1.2 Core schema and migrations

Spec: `docs/modules/03-core.md` section `Tables` (20 tables).

Files: `src/core/db/schema/*.ts`, `drizzle/core/0001_init.sql`, `tests/core/schema.test.ts`.

Steps:

1. One schema file per area: business, users, sessions, parties, catalog,
   settings, audit, files, outbox, jobs, licenses, api keys, numbering.
2. `core_parties.merged_into_id` is a self-FK with `ON DELETE RESTRICT`.
3. Unique indexes on `core_products.sku`, `core_products.barcode` (partial,
   `WHERE barcode IS NOT NULL`), and user email. `core_parties.phone` is indexed
   but not unique: a duplicate warns at the service layer and does not block.
4. `core_businesses` is the settings row and enforces one row with
   `CHECK (id = 'business')`. The module spec names it, so there is no separate
   `core_settings` table.
5. `drizzle/core/0001_init.sql` is generated once and never edited after merge.

Tests: every table exists; constraints reject duplicates; party delete with
references is restricted; settings second row rejected.

Exit: `npm test tests/core/schema.test.ts`.

## P1.3 Authentication, users, roles, permissions

Spec: `docs/modules/03-core.md` features CR-02, CR-03; `docs/02-integrations.md` section 5.

Files: `src/core/auth/*.ts`, `src/app/(auth)/login/page.tsx`, `src/app/api/auth/*/route.ts`, `src/core/auth/permissions.ts`, `tests/core/auth.test.ts`.

Steps:

1. Password hashing with `scrypt` and a per-user salt, stored as
   `scrypt$N$r$p$salt$hash`.
2. Session token is 32 random bytes; only its SHA-256 hash is stored.
3. Cookie is `httpOnly`, `sameSite=lax`, `secure` when the request is HTTPS,
   and expires after the configured idle window.
4. Five consecutive failures lock the account for the configured duration;
   the counter resets on success and when the lock expires.
5. Permission map is a static record from role to permission keys. `requirePermission`
   returns 403 for staff on an owner-only key.
6. Logout deletes the session row, so the cookie is dead server-side.

Tests: the six assertions named in the orchestration plan.

Exit: `npm test tests/core/auth.test.ts`.

## P1.4 Shell, navigation, settings, states

Spec: `docs/modules/03-core.md` CR-04, CR-15; `docs/00-architecture.md` section 8.

Files: `src/app/(app)/layout.tsx`, `src/components/ui/*.tsx`, `src/app/(app)/settings/page.tsx`, `src/core/settings/*.ts`, `tests/core/settings.test.ts`.

Steps:

1. Settings are one row: business name, address, phone, timezone, currency,
   tax rate, receipt header.
2. The shell reads installed modules from the registry and renders their nav
   items in manifest order.
3. A nav item with a permission the user lacks is not rendered, and the route
   still returns 403 if typed directly.
4. Empty state and error boundary components are shared, not per module.
5. The settings form validates with Zod and reports field errors inline.

Tests: settings persist as one row; uninstalled module nav is hidden;
unauthorized link hidden and route forbidden; empty state renders.

Exit: `npm test tests/core/settings.test.ts`.

## P1.5 Catalog and party directory

Spec: `docs/modules/03-core.md` CR-06, CR-07.

Files: `src/core/catalog/*.ts`, `src/core/parties/*.ts`, `src/core/parties/phone.ts`, `src/core/csv/*.ts`, `src/app/(app)/catalog/**`, `src/app/(app)/parties/**`, `tests/core/parties.test.ts`.

Steps:

1. `normalizePhone(raw)` accepts `08`, `628`, `+628`, spaces, dashes, and dots,
   strips a leading `0`, and returns `+62...`. It rejects anything that does not
   become 8 to 15 digits after `+62`.
2. Party create warns on an existing normalized phone but does not block.
3. CSV parser handles quoted fields, a UTF-8 BOM, CRLF, and an embedded comma.
   A single bad row aborts the import with zero rows committed.
4. CSV export writes a header and UTF-8 bytes with a BOM.
5. `CatalogPort` and `PartyPort` are implemented here against these tables.

Tests: the six assertions named in the orchestration plan, including the
round-trip of a long Indonesian name.

Exit: `npm test tests/core/parties.test.ts`.

## P1.6 Party merge execution

Spec: `docs/modules/03-core.md` CR-07 merge; `docs/00-architecture.md` section 6.

Files: `src/core/parties/merge.ts`, `src/core/parties/merge-registry.ts`, `tests/core/merge.test.ts`.

Steps:

1. `mergeParties(fromId, toId, actorUserId)` opens one `withTx`.
2. It calls every registered `PartyMergePort.repoint(from, to, tx)` in
   registration order.
3. It sets `merged_into_id` on the losing party, writes a merge log row with
   actor and timestamp, and does nothing else.
4. A throw from any port rolls the whole thing back.
5. Running the same merge twice is a no-op.
6. `core.party.merged` is emitted after commit, never inside the transaction.

Tests: two fake modules repoint in one transaction; second fails and rolls back
the first; idempotent rerun; losing party keeps `merged_into_id`; log row; event
only after commit.

Exit: `npm test tests/core/merge.test.ts`.

## P1.7 Money, tax, numbering

Spec: `docs/04-decisions.md` ADR-020 item 3; `docs/modules/03-core.md` money area.

Files: `src/core/money/*.ts`, `src/core/numbering/*.ts`, `tests/core/money.test.ts`.

Steps:

1. `formatIdr(n)` renders `Rp1.234.567` with dots and no decimals.
2. `splitIdr(total, parts)` uses BigInt, distributes the remainder to the
   earliest parts, and mirrors for negatives: `splitIdr(-7, 4)` is
   `[-2,-2,-2,-1]`, and each line sums to zero against the positive split.
3. `taxIdr(base, ratePct)` rounds half away from zero and is applied once.
4. Document numbers are allocated inside the caller's transaction with an
   `UPDATE ... RETURNING` style increment, so two concurrent allocations cannot
   collide and no gap appears on rollback.
5. Inputs are integers; a non-integer or unsafe integer throws.

Tests: the eight assertions named in the orchestration plan, including the
frozen mirror rule and the concurrent allocation test.

Exit: `npm test tests/core/money.test.ts`.

## P1.8 Audit and files

Spec: `docs/modules/03-core.md` CR-08, CR-11.

Files: `src/core/audit/*.ts`, `src/core/files/*.ts`, `src/app/api/files/**`, `tests/core/files.test.ts`.

Steps:

1. `AuditPort.append` inserts into `core_audit_logs` inside the caller's tx.
2. No update or delete path exists, and a grant-revoking trigger is not needed
   because the API exposes only insert and list.
3. File store writes bytes under `FILES_DIR/<yyyy>/<mm>/<uuid>`, records mime,
   size, and SHA-256 in `core_files`.
4. Upload rejects a mime type outside the allowlist and a size above the limit.
5. There are no signed URLs: CR-11 says access requires permission, so every
   read resolves the session and checks `files.read`.
6. Reading without permission returns 403 before any bytes are sent.

Tests: the four assertions named in the orchestration plan.

Exit: `npm test tests/core/files.test.ts`.

## P1.9 Events, outbox, dispatcher, inbound webhooks

Spec: `docs/02-integrations.md` sections 1, 3, 5, 6.

Files: `src/core/events/bus.ts`, `src/core/outbox/*.ts`, `src/core/webhooks/in.ts`, `src/app/api/webhooks/**`, `tests/core/outbox.test.ts`.

Steps:

1. Typed bus keyed by `EventName`, with `on` and `emit`; emit after commit only.
2. `enqueueOutbox(tx, envelope)` inserts in the caller's transaction.
3. Dispatcher claims due rows with a lease, delivers, and backs off
   exponentially on failure.
4. After five failures the row is dead-lettered and the owner is alerted.
5. A handler throwing does not roll back the producing write.
6. Inbound webhooks store `idempotency_key` unique with the response body; a
   replay returns the stored response and performs no second write.

Tests: the six assertions named in the orchestration plan.

Exit: `npm test tests/core/outbox.test.ts`.

## P1.10 Scheduler, jobs, owner notifications

Spec: `docs/modules/03-core.md` CR-10, CR-19; ADR-012.

Files: `src/core/jobs/*.ts`, `src/core/notifications/*.ts`, `src/app/(app)/jobs/page.tsx`, `tests/core/jobs.test.ts`.

Steps:

1. Job rows have `run_at`, `leased_until`, `attempts`, `status`.
2. The worker claims with a lease longer than the run budget and renews
   nothing; a crashed lease expires and the job reruns. The lease must outlive
   a normal run, otherwise a second worker can start the same job while the
   first still runs.
3. Run history records start, end, outcome, and error text.
4. `NotificationPort.alert` dedupes on `condition_key` plus a re-arm window; the
   same condition does not alert twice.
5. No inbox table and no inbox route exist.

Tests: the five assertions named in the orchestration plan, using a fake
transport until P1.11 exists.

Exit: `npm test tests/core/jobs.test.ts`.

## P1.11 Provider credentials and WhatsApp transport

Spec: `docs/02-integrations.md` section 4, WhatsApp row and provider notes.

Files: `src/core/integrations/credentials.ts`, `src/core/messaging/*.ts`, `src/core/messaging/whatsapp.ts`, `src/app/(app)/integrations/**`, `tests/core/messaging.test.ts`.

Steps:

1. Credentials are encrypted with AES-256-GCM using a key derived from
   `SESSION_SECRET`; the API returns a masked value only.
2. Rotate writes a pending secret, tests it, and promotes it only on success.
3. WhatsApp adapter sends text, template, and media; it stores the provider
   message id and treats a duplicate id as one row.
4. A free-form send outside the 24-hour window returns
   `{ ok: false, reason: 'conflict', message: 'template required' }`.
5. A provider failure enqueues an outbox retry and marks the message failed
   after the final attempt.

Tests: the five assertions named in the orchestration plan.

Exit: `npm test tests/core/messaging.test.ts`.

## P1.12 AI gateway

Spec: `docs/02-integrations.md` section 4, LLM row; `docs/modules/03-core.md` CR-14 infrastructure.

Files: `src/core/ai/*.ts`, `tests/core/ai.test.ts`.

Steps:

1. Disabled by default; `complete` returns `{ ok: false, reason: 'disabled' }`
   without calling the network.
2. Timeout is enforced with `AbortSignal.timeout`.
3. Usage rows record module, tokens in, tokens out, and duration.
4. The API key is read from the credential store, never from a request.
5. Modules pass a prompt and context; the adapter owns the system prompt.

Tests: the five assertions named in the orchestration plan.

Exit: `npm test tests/core/ai.test.ts`.

## P1.13 License, install, add-on activation, registry, null adapters

Spec: `docs/00-architecture.md` section 8; `docs/modules/03-core.md` CR-05.

Files: `src/core/license/*.ts`, `src/core/license/public-key.ts`, `src/core/install/*.ts`, `src/core/manifest/registry.generated.ts`, `scripts/generate-registry.ts`, `scripts/license-keygen.ts`, `scripts/license-issue.ts`, `tests/core/license.test.ts`.

Steps:

1. The license file is JSON plus an Ed25519 signature over the canonical
   payload; the public key is a build-time constant in `public-key.ts`.
2. `license-issue.ts` signs with a private key held outside the repository.
3. Claims list modules, add-ons, a semver range, and an expiry.
4. An invalid or expired license is a soft failure (ADR-015): Core keeps
   writing, unlicensed modules and add-ons stay disabled, and `/api/health`
   reports the license state. Read-only is reserved for a failed migration or
   a schema version mismatch: reads work and every mutating route returns 403
   with `schema_read_only`.
5. Only uid 0 may lift read-only, and the override is logged.
6. Install applies the module's base migrations once and records the license id.
7. Add-on on applies only its tagged migrations; off means routes 404 and its
   migrations are absent.
8. The registry generator imports each installed module's manifest and writes
   `registry.generated.ts`; no hand edits.
9. Every null adapter returns its documented reason, including
   `PaymentPort` to `manual_only` and `LocationPort` to `unavailable`.

Tests: the ten assertions named in the orchestration plan plus the null
adapter boundary checks.

Exit: `npm test tests/core/license.test.ts`.

## P1.14 Health and dashboard host

Spec: `docs/modules/03-core.md` CR-01, CR-16.

Files: `src/app/api/health/route.ts`, `src/app/(app)/page.tsx`, `src/core/dashboard/*.ts`, `tests/core/health.test.ts`. The baseline `src/app/page.tsx` is removed: it performed per-module KPI math, which CR-16 forbids, and it collided with the `(app)` dashboard route.

Steps:

1. `/api/health` returns version, db ok, migration versions, installed modules,
   license state, worker heartbeat age, and per-integration status.
2. An optional provider being down reports `degraded` without failing health.
3. The dashboard renders one card per installed manifest and none for an absent
   module; Core computes no module KPI.

Tests: the three assertions named in the orchestration plan.

Exit: `npm test tests/core/health.test.ts`.

## P1.15 Backup, restore, inbound API keys, base export

Spec: `docs/modules/03-core.md` CR-17, CR-18, CR-20 base.

Files: `scripts/backup.ts`, `scripts/restore.ts`, `src/core/backup/*.ts`, `src/core/api-keys/*.ts`, `src/core/export/*.ts`, `tests/core/backup.test.ts`. The backup and restore logic sits in `src/core/backup` so tests can import it; the scripts are thin CLI wrappers behind `TAKTIS_BACKUP_CLI` and `TAKTIS_RESTORE_CLI`.

Steps:

1. Backup runs `VACUUM INTO` to a dated file, then writes a manifest with size
   and SHA-256 of the database and of the files directory.
2. Failure alerts the owner through `NotificationPort`.
3. Restore copies the backup into a fresh path and runs health against it.
4. API keys are shown once, stored as SHA-256, scoped to one module, and rate
   limited per key.
5. Base export writes the SQLite file plus one CSV per module.

Tests: the seven assertions named in the orchestration plan.

Exit: `npm test tests/core/backup.test.ts`.

## P1.16 Gate G1

Spec: `docs/03-non-goals.md` boundary tests that do not need a business module.

Files: `tests/gates/g1.test.ts`, `docs/superpowers/plans/gates/g1.md`.

Steps:

1. Write the boundary tests: null adapters, event handler rule, read-only boot.
2. Install Core only, boot, log in, change a setting, import a party, merge two
   parties with fake modules, restart the outbox, expire the license. Expiry is
   the soft failure from ADR-015; the read-only case is a schema failure.
3. Run `npm run verify` and `npm run gate:g1`.
4. Write the gate report with evidence and unverified items.

Exit: `npm run verify`; `npm run gate:g1`.
