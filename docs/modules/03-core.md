# Module 03: TAKTIS Core

Always installed. Kernel plus interactive UI shell. Not sold separately.

## Purpose

Core is the platform every other module depends on. It owns identity, shared master data, party merge, transport, scheduling, storage, audit, licensing, module installation, and the UI frame. It does not own business operations.

## Position

| Property | Value |
|---|---|
| Hard dependency | none |
| Required by | all modules |
| Optional enrichment | none |
| Sellable | no, always installed |
| Current repo state | registry, event bus, outbox-less webhook dispatcher, health route. No auth, no migrations, no UI shell for admin, no install table, no license check |

## Owns

- users, sessions, roles, permissions
- product catalog (identity, base unit, category, HPP, sell price, barcode, active)
- party directory (customers and suppliers, normalized phone, email, address, tags)
- party merge execution and merge log
- business settings and tax rate
- module installation and license record
- audit log
- outbox and delivery worker
- scheduler
- file storage
- integration credentials and provider adapters
- messaging transport, WhatsApp in the base
- AI gateway, installed with the AI add-on
- numbering
- owner alerts over the messaging transport, no in-app inbox
- global search
- backup and restore
- UI shell and dashboard host

## Does not own

- stock quantity, movements, reservations, locations
- orders, payments, margins
- batches, BOM, production stages
- customer pipeline, segments, LTV
- conversations, FAQs, handoffs
- posts, campaigns, publishing

## Tables

| Table | Purpose |
|---|---|
| `core_businesses` | single settings row: name, address, currency, timezone, tax, receipt header |
| `core_users` | email, password hash, name, role, active |
| `core_sessions` | session id hash, user id, expiry, user agent, ip |
| `core_roles`, `core_permissions` | two fixed roles and module-scoped permission keys |
| `core_module_installs` | module id, version, schema version, license id, core version, installed at, active |
| `core_licenses` | license id, module ids, add-on ids, issued at, expires at, signature verified at |
| `core_products` | sku, name, base unit, category, hpp, sell price, barcode, active |
| `core_parties` | type customer or supplier, name, normalized phone, email, address, tags, merged_into_id |
| `core_party_merges` | from party, into party, actor, candidates merged, time |
| `core_audit_logs` | actor, module, action, entity, before/after hash, ip, time |
| `core_outbox` | event, target, payload, attempts, status, next attempt, dead letter |
| `core_jobs` | name, module, schedule, lease, last run, result |
| `core_job_runs` | job id, started at, finished at, outcome running or ok or failed, error |
| `core_alert_state` | condition key, last sent at. One row per alert condition |
| `core_worker_heartbeat` | single row with id `worker`, last seen at |
| `core_files` | path, mime, size, owner module, checksum |
| `core_integrations` | provider, credentials encrypted, status, last check |
| `core_messages` | transport metadata: channel, provider id, status, cost, no body retention beyond policy |
| `core_webhooks_in` | provider event id, idempotency key, payload hash, response |
| `core_webhooks_out` | client subscriptions, secret, active |
| `core_api_keys` | hashed key, module scope, label, last used |
| `core_sequences` | document type, prefix, next value |
| `core_supplier_prefixes` | SKU prefix to supplier party binding for auto-supplier matching |
| `core_meta` | internal instance metadata key-value store (e.g., `install_id`) |

Add-on tables, applied only when licensed:

| Table | Arrives with |
|---|---|
| `core_ai_usage` | AI gateway add-on |
| `core_export_runs` | data export add-on |

## Features

| ID | Feature | Phase | Acceptance |
|---|---|---|---|
| CR-01 | Health and version endpoint | P0 | Reports db, migration version, installed modules, license status, worker heartbeat, integration status. Returns 200 when optional integrations are down |
| CR-02 | Authentication | P0 | Login sets an httpOnly session cookie, logout clears it, 5 failed attempts locks the account. No email reset. The owner resets a password from the admin screen or CLI |
| CR-03 | Users, roles, permissions | P0 | Two fixed roles, owner and staff, with a fixed permission map. Owner invites staff, permission denied returns 403 and hides nav. No custom roles |
| CR-04 | Business settings | P0 | Name, address, currency, timezone, tax rate, receipt header persisted and used by invoices and chatbot answers |
| CR-05 | Module install | P0 | CLI install applies the module's base migrations in order in one transaction and records the schema version. A failure rolls back and boots read-only |
| CR-06 | Product catalog | P0 | CRUD, SKU unique, barcode optional unique, HPP and price integer IDR, one base unit, active flag hides from sales, CSV import |
| CR-07 | Party directory and merge | P0 | CRUD, phone normalized to E.164-ish local format, duplicate phone warns, type customer or supplier, tags as a text column. Merge runs in one transaction through `PartyMergePort` and is logged in `core_party_merges` |
| CR-08 | Audit log | P0 | Every write through a module records actor, action, entity id. Viewer filters by module, actor, date. No before/after diff |
| CR-09 | Outbox and worker | P0 | External effect written in the same transaction as the business write. Worker retries 5 times with backoff, dead letters, and replays from the CLI |
| CR-10 | Scheduler | P0 | Modules register jobs with a schedule. A lease prevents double run. Run history visible |
| CR-11 | File storage | P0 | Upload limited by type and size, stored on the local volume, access requires permission, checksum recorded. No signed URLs |
| CR-12 | Integration credentials | P1 | Add, test, rotate, disable a provider. Secrets encrypted at rest, never returned by the API |
| CR-13 | Messaging transport | P1 | Send text, template, media via WhatsApp. Delivery status stored. 24-hour window enforced. Telegram and email arrive later |
| CR-14 | AI gateway | P2 | Prompt execution with timeout and token budget, usage logged per module, disabled returns a typed error. Add-on only |
| CR-15 | UI shell | P0 | Nav rendered from installed modules, active route, permission-aware, mobile usable, empty and error states |
| CR-16 | Dashboard host | P1 | One fixed summary card per installed module, supplied from its manifest. No widget registry, no KPI math in Core |
| CR-17 | Backup and restore | P0 | Scheduled `VACUUM INTO`, a documented restore command, backup failure alerts the owner |
| CR-18 | Inbound API keys | P1 | One key per install, module scope checked by path, rate limited, idempotency key required on writes |
| CR-19 | Owner alerts | P1 | Owner WhatsApp alerts only. No in-app inbox. One alert per condition |
| CR-20 | Data export | P2 | SQLite file copy plus per-module CSV in the base. Full zip export with files is an add-on |

## Ports provided

`CatalogPort`, `PartyPort`, `PartyMergePort` (orchestrator), `MessagingPort`, `AiPort`, `SchedulerPort`, `AuditPort`, `FilePort`, `NotificationPort`, `SearchPort`, `NumberingPort`, `ExportPort`, `PaymentPort` (adapter).

## Ports consumed

None. Core is the bottom of the dependency graph. Core calls module `PartyMergePort` implementations, which is orchestration, not a dependency on module internals.

## Events produced

`core.module.installed`, `core.backup.completed`, `core.integration.degraded`, `core.party.merged`. All post-commit notifications.

## Events consumed

All module events, for notification fan-out and dashboard invalidation. Core must not mutate module data in response.

## Stack

| Layer | Choice | Note |
|---|---|---|
| Framework | Next.js 15 App Router, React 19, TypeScript strict | already in repo |
| Database | SQLite via `better-sqlite3`, Drizzle ORM, WAL | already in repo |
| Migrations | Drizzle Kit generated SQL, applied by a bootstrap runner, versioned per module | missing in repo, required |
| Auth | session table plus `node:crypto` scrypt | avoids a native password dependency |
| License | Ed25519 verify with an embedded public key | no phone-home |
| Validation | one schema library at the API boundary | new dependency, decide once, use everywhere |
| UI | Tailwind CSS, server components for reads, client components for forms | Tailwind config missing in repo |
| Jobs | `core_jobs` lease loop in the app process | no external queue |
| Files | local volume under `/data/files`, optional S3-compatible mirror | no CDN dependency |
| Email | SMTP adapter | later add-on |
| AI | OpenAI-compatible HTTP adapter | AI add-on |
| Tests | `node:test` plus a temporary SQLite file per test | no test framework dependency |

## Integration points

| Direction | Counterpart | Mechanism |
|---|---|---|
| Outbound | WhatsApp | `MessagingPort` to provider adapter, outbox delivery. One TAKTIS-owned Meta app, per-client WABA |
| Outbound | n8n, client scripts | signed webhook from outbox |
| Inbound | n8n, marketplaces, payment providers | `/api/v1/webhooks/<provider>` with signature verification |
| Inbound | module APIs | `/api/v1/<module>/...` with API key |
| Internal | all modules | ports, events, manifests |
| Internal | module `PartyMergePort` | synchronous repoint inside the Core merge transaction |

## Non-goals

| Do not implement | Belongs to |
|---|---|
| Stock levels, locations, reservations, movements | Warehouse |
| Order state, payment state, margin | Sales |
| Customer pipeline, segments, LTV | CRM |
| Conversation threads, FAQ matching | Chatbot |
| Post calendar, publishing | Content |
| BOM, batch stages | Production |
| Module KPI computation | owning module |
| Visual workflow builder | n8n |
| Accounting ledger | future Finance module |

## Resolved questions

1. Product price history lives in Core only as the current value; Sales keeps an immutable snapshot per order line.
2. Core encrypts credential fields only, not the whole database.
3. Global search is P1: a simple provider registry once each module exposes a search function.
4. License enforcement is a signed file checked at boot. Root can bypass it; the license is a sales and upgrade mechanism, not a lock.

## Acceptance checklist

- [ ] Fresh install creates all Core tables and one business row
- [ ] Login required for every page except login and health
- [ ] Installing Sales without Warehouse works, and the UI says stock is not verified
- [ ] A killed process during outbox delivery resumes delivery after restart
- [ ] Backup file restores into a working install on a clean machine
- [ ] No module table is written by Core code, except through `PartyMergePort`
- [ ] An expired license boots the app with the unpaid modules disabled and health reporting why
- [ ] Installing an add-on applies its tagged migrations once and does not re-run base migrations
