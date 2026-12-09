# Architecture

Date: 2026-12-09
Scope: the whole system, one deployment per client.

## 1. Constraints that drive the architecture

| Constraint | Consequence |
|---|---|
| Sold as ready-made products deployed on the client's server | One installable artifact, no SaaS control plane required at runtime |
| Client is a UMKM or solopreneur, often non-technical | Boring operations: one container set, one volume, one domain, one backup command |
| Modules sold separately | Install-time enablement, per-module migrations, per-module permissions |
| Core is mandatory and is the interactive UI | Core is the kernel plus the shell. Modules register into it |
| Modules must be compatible | Shared entities live in Core. Modules reference them by ID and communicate through ports and events |
| Low operational budget | No message broker, no service mesh, no Kubernetes, no separate analytics warehouse |
| Data ownership promised to the client | Local database file, portable export, no mandatory cloud dependency |

## 2. Architecture options considered

| Option | Shape | Strengths | Weaknesses for this business | Verdict |
|---|---|---|---|---|
| A. Modular monolith with a shared kernel | One Next.js process, one SQLite database, modules as internal packages behind ports | Simple deploy, transactional consistency, one backup, cheapest to operate, matches single VPS | One process scales vertically only; a module bug can affect the whole app | **Chosen** |
| B. Microservices per module | Separate service and database per module, HTTP or queue between them | Independent scaling and failure isolation | Seven services plus seven databases per client, distributed transactions for stock and orders, heavy ops for a 5-person shop, impossible to support at one-time pricing | Rejected |
| C. Plugin runtime with dynamic code loading | Modules loaded at runtime from a package or directory | True install/uninstall without rebuild | Runtime loading in Next.js is fragile, security surface is large, migrations become unpredictable | Rejected |
| D. Multi-tenant SaaS with per-tenant schemas | One deployment serving many businesses | Shared infrastructure cost | Contradicts the self-hosted promise and data ownership; cross-tenant blast radius | Rejected |
| E. Modular monolith plus an optional hosted control plane | Same as A, with an optional license and update service | Enables paid maintenance and updates | Adds a dependency the client did not ask for; can be added later without changing the runtime | **Deferred, compatible with A** |

Option A is the only one that satisfies transactional stock and margin correctness, one-command deployment, and a supportable cost model. It does not block Option E later, because module manifests and license checks are already part of the contract.

## 3. The kernel and the modules

The system has two layers.

**Kernel (owned by TAKTIS Core, module 03, always installed).** Shared capabilities and shared master data:

| Kernel area | Owns | Why it cannot live in a module |
|---|---|---|
| Identity | users, sessions, roles, permissions | Every module needs it; duplicating auth is a security risk |
| Product catalog | SKU, name, unit, category, HPP, sell price, active flag | Warehouse, sales, production, and content all reference the same product |
| Party directory | customers and suppliers, normalized phone, email | Sales, CRM, and chatbot must resolve the same person |
| Party merge | merge execution, merge log, cross-module repoint | Identity is shared; a half-merged party breaks sales, CRM, and chatbot at once |
| Money | integer IDR, rounding policy, tax rate, formatter | Margin math and receipts must agree everywhere |
| Business settings | name, address, timezone, currency, tax, receipt header | Single source for chatbot answers, invoices, and reports |
| Module installation | installed modules, applied migrations, license state | Selling modules requires a record of what was bought |
| Scheduling | job registration, leases, retries | Content, CRM reminders, and stock digests need one scheduler |
| Messaging transport | WhatsApp in the base, Telegram and email later, templates, delivery status | Multiple modules send messages; credentials must not be duplicated |
| AI gateway | provider key, prompt execution, usage log, limits. Installed with the AI add-on | Chatbot and content both use it; keys belong in one place |
| Storage | file volume, metadata, access control | Content assets, payment proofs, and attachments share one store |
| Audit | append-only audit log | One tamper-evident trail, not seven |
| Outbox and delivery | durable external side effects | In-memory events lose work on restart |
| UI shell and dashboard host | nav, layout, permission gates, one summary card per module | Core is the interactive UI by definition |

**Modules.** Each module owns only its operational records and its features. A module:

- declares a manifest (see section 8)
- owns its own tables and migration files
- exposes a port implementation if other modules need to read it
- publishes and consumes domain events
- supplies nav items, pages, permissions, and its dashboard summary card
- never imports another module's internals

## 4. Dependency rules

Allowed directions:

```
module  ->  kernel (Core)            allowed, always
module  ->  port interface           allowed, declared in kernel
module  ->  another module internals forbidden
kernel  ->  module internals         forbidden
module  ->  external API             only through Core adapters
```

Module-to-module interaction has exactly three permitted forms:

1. **Port call** (synchronous, in-process). The provider module implements an interface declared by the kernel. Consumers depend on the interface, not the implementation.
2. **Domain event** (in-process, typed, post-commit). Producer emits after commit as a notification. Consumers refresh a view or a projection, never write a business record. Durable work uses a port call or the outbox.
3. **Read model query** through a port, never a direct table read.

When a provider module is not installed, the kernel binds a **null adapter**:

| Port | Missing provider behavior | Consumer must degrade to |
|---|---|---|
| `StockPort` | returns `{ ok: false, reason: 'unavailable' }`, reservation is a no-op recorded as `unverified` | order can be confirmed with `stock_verified=false` |
| `LocationPort` | returns `{ ok: false, reason: 'unavailable' }` | stock screens omit the location and stock actions are unavailable |
| `OrderPort` | returns `{ ok: false, reason: 'unavailable' }` | chatbot answers "order lookup not available" |
| `ConversationPort` | returns `{ ok: false, reason: 'unavailable' }` | CRM timeline omits conversations |
| `PartyMergePort` | not called, the module has no party references | merge completes for the installed modules only |
| `PaymentPort` | returns `{ ok: false, reason: 'manual_only' }` | manual transfer with proof upload stays available |

This is what makes modules individually sellable without hidden coupling: sales works without warehouse, production does not (it needs stock by definition), CRM works without sales but has no automatic history.

## 5. Data ownership map

Single tenant. No `businessId` on module tables. `core_businesses` holds exactly one row used as settings.

| Owner | Tables | Notes |
|---|---|---|
| Core | `core_businesses`, `core_users`, `core_sessions`, `core_roles`, `core_permissions`, `core_module_installs`, `core_licenses`, `core_products`, `core_parties` (tags and `merged_into_id` live here), `core_party_merges`, `core_audit_logs`, `core_outbox`, `core_jobs`, `core_files`, `core_integrations`, `core_messages`, `core_webhooks_in`, `core_webhooks_out`, `core_api_keys`, `core_sequences` | Master data and platform state |
| 01 Warehouse | `wh_locations`, `wh_stock_levels`, `wh_stock_movements`, `wh_reservations`, `wh_counts`, `wh_count_lines`, `wh_stock_receipts`, `wh_stock_receipt_lines` | Quantity and location, not product identity. Purchase order tables arrive with the purchase order add-on |
| 02 Production | `prod_boms`, `prod_bom_lines`, `prod_batches`, `prod_batch_materials`, `prod_stage_logs` | BOM and execution, not catalog. Costing and subcontract tables arrive with their add-ons |
| 04 Sales | `sales_orders`, `sales_order_items`, `sales_payments`, `sales_shipments`, `sales_channels` | Order lifecycle and money owed. Returns tables arrive with the returns add-on |
| 05 Content | `cnt_campaigns`, `cnt_posts`, `cnt_post_targets`, `cnt_assets` | Planning and publication, not revenue. Template and metrics tables arrive with their add-ons |
| 06 CRM | `crm_profiles`, `crm_interactions`, `crm_merge_candidates`, `crm_tasks` | Relationship state, not identity. Saved segments and per-channel consent arrive later |
| 07 Chatbot | `bot_channels`, `bot_conversations`, `bot_messages`, `bot_faqs`, `bot_canned_replies` | Conversations, not customer master |

Schema moves required versus the current repo:

| Current | Becomes | Reason |
|---|---|---|
| `wh_products` | `core_products` (identity, HPP, price) plus `wh_stock_levels` (quantity per location) | Sales and production must reference the same product |
| `crm_customers` | `core_parties` (identity, tags) plus `crm_profiles` (stage, source, notes) | Chatbot and sales must resolve the same person |
| `sales_order_items.product_name`, `unit_hpp` | FK to `core_products` plus immutable price and HPP snapshot columns | Snapshot stays, but the reference is explicit |
| `prod_batches.output_sku`, `materials_json` | FK `output_product_id` plus `prod_batch_materials` rows | Avoid JSON and string SKUs |
| `core_webhooks` | `core_webhooks_out` plus `core_outbox` | Durable delivery with retry |
| (new) | `wh_locations` plus `location_id` on levels, movements, and reservations | One default location in the base; extra locations are rows, not a schema change |
| (new) | `core_party_merges` plus `core_parties.merged_into_id` | Merge is auditable and reversible; modules repoint through `PartyMergePort` |
| `core_settings` | `core_businesses` only | One settings row, no duplicate settings table |
| `core_product_units` | dropped | One base unit per product in the MVP |
| `core_party_tags` | `core_parties.tags` text | Tags are a shared label column, not a join table in the MVP |

## 6. Integration patterns

| Pattern | Use | Guarantee |
|---|---|---|
| Port call inside a DB transaction | Stock reservation and deduction during order confirmation, material consumption during production completion | Atomic with the business write |
| In-process domain event | Notifications only: dashboard invalidation, refresh an open view, owner alert | At-most-once, ordered per aggregate, lost if the process dies before handling. Never the only record of a business fact |
| Outbox row written in the same transaction | Anything external: WhatsApp, email, webhook, payment callback, marketplace sync | At-least-once delivery with retry and dead-letter state |
| Inbound module API | n8n, marketplace pushes, external forms | Authenticated by API key, idempotency key required for writes |
| Outbound webhook | Client's own n8n flows | HMAC signature, timestamp, retry with backoff |
| UI manifest | Pages, nav, permissions, summary card | Rendering only, no data access |

Rule: internal module effects that must be consistent with the business write run synchronously inside the transaction. Only external effects go through the outbox.

**Transaction context.** Every mutating port takes a `tx: Tx` handle as its last argument. The request boundary or the orchestrating module opens the handle; port implementations join it and never call `BEGIN` or `COMMIT`. This is mandatory with a single SQLite connection: an implicit transaction is connection-wide, so a second request could join it across an `await`.

**Result shape.** Optional ports return `PortResult<T> = { ok: true; data: T } | { ok: false; reason: 'unavailable' | 'disabled' | 'manual_only' | 'conflict'; message?: string }`. A null adapter reports absence, it does not throw.

## 7. Runtime topology

```
docker compose
  app        Next.js standalone, node 22, non-root, port 3000 internal
             serves UI, API, inbound webhooks
             runs the in-process job worker (lease-based, one instance)
  caddy      TLS termination, reverse proxy, automatic certificates
  volume     /data/taktis.db (SQLite WAL), /data/files, /data/backups
  env        APP_DOMAIN, SESSION_SECRET, TAKTIS_MODULES, provider keys
```

Why the worker runs in the app process: SQLite allows one writer. A second container writing to the same file increases lock contention and complicates backup. A separate worker becomes justified only when job volume or long-running media processing appears, and only after moving to a server database. Document this as a scaling boundary, not a permanent decision.

Backup: a scheduled job runs `VACUUM INTO /data/backups/<timestamp>.db`, copies the files directory manifest, and optionally pushes to a client-provided target. Restore is a documented command, not an improvisation.

Health: `/api/health` reports app version, database reachability, migrations applied, installed modules, worker heartbeat, and integration status. It must not fail because an optional integration is down.

## 8. Module contract

Every module ships a manifest.

```ts
interface TaktisModuleManifest {
  id: 'warehouse' | 'production' | 'sales' | 'content' | 'crm' | 'chatbot';
  name: string;
  version: string;              // semver of the module
  schemaVersion: number;        // last applied migration number
  builtForCore: string;         // semver range, e.g. '^2.1'
  requires: Array<{ id: string; range: string }>;  // hard dependencies, e.g. [{ id: 'core', range: '^2.1' }]
  enhances: string[];           // optional consumers, documentation only
  permissions: Array<{ key: string; label: string }>;
  navItems: NavItem[];
  dashboard: { label: string; summary: string } | null; // one fixed card, no layout editor
  jobs: JobDefinition[];        // scheduler registrations
  eventsProduced: string[];
  eventsConsumed: string[];
  portsProvided: string[];      // e.g. ['StockPort', 'PartyMergePort']
  portsConsumed: string[];      // e.g. ['CatalogPort', 'PartyPort']
  migrations: Array<{ file: string; addon?: string }>;  // ordered; addon migrations apply when licensed
}
```

Install flow:

1. Core verifies the signed license file, then reads the manifest and checks `requires` against the installed Core and module versions.
2. Core applies the module's base migration files in order in one transaction, recording `schemaVersion`.
3. Core inserts a `core_module_installs` row with the license id and the Core version it was installed against.
4. The UI shell picks up the module's nav on next request.
5. Uninstall is soft: mark inactive, keep tables, hide UI. Hard drop is a separate administrative action with backup.

Add-on activation flow:

1. The client receives a new signed license file listing the add-on.
2. Core verifies the signature and writes `core_licenses`.
3. Core applies the manifest's migration files tagged for that add-on in one transaction, then records the new `schemaVersion`.
4. The feature's nav, routes, and jobs become active on the next request.
5. Failure rolls back the migrations and leaves the module at its previous `schemaVersion`.

Upgrade flow: back up first, apply pending migrations for Core and each installed module in dependency order, verify the license still covers them, then boot. A failed migration rolls back that module and boots the app read-only with the failure in `/api/health`.

## 9. Request lifecycle example: confirming an order

1. `POST /api/v1/sales/orders/:id/confirm` with an idempotency key.
2. Sales validates the party and product via `PartyPort` and `CatalogPort`.
3. Sales opens a SQLite transaction.
4. Sales writes the order status change and payment expectation.
5. Sales calls `StockPort.reserve(input, tx)`. Warehouse checks availability and writes reservations plus movements inside the same transaction. If insufficient, it returns a typed conflict and Sales aborts the transaction.
6. Sales writes an outbox row through Core's outbox port for the WhatsApp confirmation, in the same transaction.
7. Transaction commits.
8. The worker delivers the WhatsApp message and marks the outbox row.
9. Sales emits `sales.order.confirmed` after commit. The event is a notification: the dashboard invalidates and CRM refreshes an open view. CRM LTV and the timeline are derived from paid orders and `OrderPort`, not written from this event. Warehouse computes low stock inside its own movement write.
10. If a notification handler fails after commit, the business fact is already safe. Any derived data is rebuilt from source tables. Only external effects have a durable outbox row.

The critical property: stock and order state commit or roll back together. This is why the monolith was chosen.

## 10. Failure modes and guarantees

| Failure | Behavior |
|---|---|
| Process crash after commit, before notification handling | External effects are recovered from the outbox. In-process notifications are at-most-once and may be lost; derived data is rebuilt from source tables, so CRM LTV and timelines must be port reads or rebuildable projections |
| Port implementation opens its own transaction | Forbidden. The implementation joins the caller's `tx` handle or the write fails |
| Duplicate inbound webhook | Idempotency key on `core_webhooks_in`; second delivery returns the stored result |
| Duplicate outbound delivery | Outbox consumers dedupe on `eventId`. TAKTIS guarantees at-least-once for external effects, not exactly-once |
| Integration provider down | Outbox retries with backoff, then dead-letter; health shows degraded, business writes continue |
| Migration failure on upgrade | Transaction rollback, `schemaVersion` unchanged, app boots read-only and reports the failure |
| Database corruption | Restore from the latest `VACUUM INTO` backup plus file manifest |

## 11. What the architecture deliberately omits

- No message broker, queue server, or Redis.
- No service discovery, no Kubernetes, no separate API gateway.
- No dynamic plugin loading.
- No multi-tenant row scoping.
- No event sourcing. Events are notifications, tables are the record.
- No cross-module analytics warehouse. Reporting stays inside the owning module.
- No generic workflow builder. Client automation is delegated to n8n through webhooks, which is what the client already uses.

## 12. Open decisions carried into `docs/04-decisions.md`

1. Single tenant confirmed per deployment.
2. Catalog, party identity, and party merge execution owned by Core.
3. Supplier stock-in owned by Warehouse; the full purchase order lifecycle is a later add-on; suppliers are Core parties.
4. Finance and cash ledger deferred to a future module, explicitly excluded from Sales.
5. Payment provider choice left as an adapter, Midtrans or Xendit.
6. LLM provider optional, behind the AI gateway, off by default.
7. Locations owned by Warehouse. One default location ships in the base; extra locations are a later add-on.
8. Internal events are post-commit at-most-once notifications. Durable work goes through a port call or the outbox.
9. Every mutating port takes an explicit `tx` handle and joins the caller's transaction.
10. Licensing is a signed file checked at boot, with no phone-home and no license server.
11. WhatsApp runs through a TAKTIS-owned Meta app; each client connects their own WABA.
