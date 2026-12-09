# Decision Records

Date: 2026-12-09
Format: lightweight ADR. Status is Proposed unless marked Accepted.

## ADR-001: Single tenant per deployment

**Status:** Accepted.

**Context:** TAKTIS sells ready-made products deployed on the client's server. The repo contains `core_businesses` and a `business_id` column that no query uses.

**Decision:** One deployment serves exactly one business. `core_businesses` holds one settings row. Module tables carry no `business_id`.

**Consequences:** Simpler queries, simpler backups, simpler restore, no cross-tenant leak risk. Cannot serve two clients from one install. Migration to multi-tenant later requires a full schema pass and a data migration, so it must be a deliberate product change, not an afterthought.

**Rejected:** Row-level tenancy with `business_id` everywhere. Adds a filter to every query and a leak risk for a benefit the sales model does not need.

## ADR-002: Modular monolith over microservices

**Status:** Accepted.

**Context:** Order confirmation must change order state, stock, and customer history together. The client runs one small VPS.

**Decision:** One Next.js process, one SQLite database, modules as internal packages behind ports.

**Consequences:** Transactions keep stock and margin correct. One backup, one deploy, one log stream. Scaling is vertical. A module bug can affect the process, so modules must not run untrusted code.

**Rejected:** Microservices per module (seven services plus seven databases per client, distributed transactions), plugin runtime (fragile), multi-tenant SaaS (contradicts the promise).

## ADR-003: Core owns product catalog and party identity

**Status:** Accepted.

**Context:** `wh_products` currently holds name, price, and HPP. `crm_customers` holds phone and email. Sales copies product name and HPP into order lines. Four modules need the same product, three need the same customer.

**Decision:** `core_products` and `core_parties` are kernel tables. Party tags are a text column on `core_parties` in the MVP, not a join table. Warehouse keeps quantity, CRM keeps relationship state, Sales keeps snapshots.

**Consequences:** One product, one customer, no duplicate master data. Requires a schema migration from the current repo before any client data exists. This is cheapest now. Merge execution is a separate decision, ADR-014.

**Rejected:** Warehouse owns products (sales cannot sell without warehouse), CRM owns customers (chatbot and sales would duplicate identity).

## ADR-004: Ports and adapters with null implementations

**Status:** Accepted.

**Context:** Modules are sold separately. Sales must work without Warehouse. Chatbot must work without Sales.

**Decision:** The kernel declares port interfaces. Provider modules implement them. Missing providers bind null adapters that return `{ ok: false, reason: 'unavailable' }` or a safe no-op. Optional ports return `PortResult<T>`, never `null` and never a throw. Every mutating port takes a `tx` handle as its last argument and joins the caller's transaction.

**Consequences:** Every consumer must handle the failure branch. That is a feature, not a bug: it makes the dependency visible in the UI. Requires discipline to keep port interfaces in the kernel, not in modules, and to avoid a port implementation opening its own transaction in a second request.

**Rejected:** Optional runtime imports with `require` in try/catch (untyped, unpredictable), hard dependencies between all modules (destroys the sales model).

## ADR-005: SQLite in WAL mode, worker in the app process

**Status:** Accepted.

**Context:** Target is one VPS per client, one to fifty users, low write volume.

**Decision:** `better-sqlite3` with WAL, busy timeout, foreign keys on. The job worker runs inside the app process with lease-based job rows.

**Consequences:** No second writer container. Backup is a file copy with `VACUUM INTO`. Horizontal scaling is not possible, which is acceptable. Long media processing or heavy reporting must not run in the request path.

**Rejected:** Postgres on the client VPS (more memory, more ops, no benefit at this size), separate worker container on the same SQLite file (lock contention, backup complexity).

## ADR-006: Supplier stock-in lives in Warehouse, the PO lifecycle is an add-on

**Status:** Accepted, amended by the scope truncation.

**Context:** None of the six business modules covers procurement. Restocking is a daily UMKM need. A full purchase order lifecycle (approvals, partial receipt, three-way matching) is the kind of second state machine the truncation moved out of the base.

**Decision:** The base ships `wh_stock_receipts` and `wh_stock_receipt_lines`: supplier, reference number, lines, and stock movements in one form, no PO state machine. Suppliers are Core parties with type `supplier`. The full `wh_purchase_orders` lifecycle is a P2 add-on and its tables arrive with that add-on's migrations.

**Consequences:** Inbound stock and supplier history exist on day one. Procurement can grow into a PO lifecycle or module 08 later without moving stock. Warehouse stays the inventory inbound owner, which is coherent.

**Rejected:** A new purchasing module now (scope creep before the first sale), suppliers inside Warehouse (duplicates party identity), shipping the full PO lifecycle in the base (unneeded state machine and support load).

## ADR-007: Finance is a future module, not a Sales side effect

**Status:** Accepted.

**Context:** The standalone HTML demo has a cash view. The site promises margin clarity, not accounting.

**Decision:** Do not implement cash book, expenses, or general ledger in Sales, Warehouse, or Core. Reserve the concept for a future Finance module. Sales owns orders, payments, and margin. Core owns tax rate.

**Consequences:** Sales stays a commerce module. Clients who need bookkeeping get an honest answer: not yet, or export to their accountant. Prevents a half-accounting system that nobody trusts.

**Rejected:** Cash ledger inside Sales (mixes revenue with cash movement), inside Core (kernel bloat).

## ADR-008: Payment provider behind an adapter, manual transfer always available

**Status:** Accepted. The gateway itself is a P2 add-on.

**Context:** Indonesian UMKM often use QRIS or bank transfer. Some use Midtrans or Xendit. Requiring a gateway blocks the first client.

**Decision:** `PaymentPort` in the kernel, Midtrans or Xendit adapters, manual transfer with proof upload as the default path. Sales owns payment records and status.

**Consequences:** Every install can take payment on day one. Gateway reconciliation is additive. Adapter choice per client, not per codebase.

**Rejected:** Hardcoding one gateway, requiring a gateway.

## ADR-009: LLM is optional and behind a gateway

**Status:** Accepted. The gateway and the LLM answer feature are P2 add-ons.

**Context:** The site sells an AI chatbot. A keyword FAQ is not AI. Sending customer data to an LLM has privacy implications.

**Decision:** `AiPort` in Core with provider key, usage log, token budget, and per-feature limits. Chatbot uses it for answer composition with retrieval and a confidence threshold. Content uses it for caption drafts. Both must work without it.

**Consequences:** No key duplication. Clients can run fully local rules. Costs are visible per install. Prompt injection must be handled at the chatbot layer.

**Rejected:** Chatbot calls the provider directly (key sprawl, no usage control), mandatory LLM (blocks privacy-sensitive clients).

## ADR-010: Module installation is database-backed and soft

**Status:** Accepted.

**Context:** `TAKTIS_MODULES` is an env var. Changing it requires a restart and cannot be done by a non-technical owner. Selling modules requires a record of what was bought.

**Decision:** `core_module_installs` records installed modules, license id, schema version, and the Core version installed against. Install applies migrations in a transaction. Uninstall marks inactive and keeps data. Env var becomes a bootstrap default only.

Two flows are part of this decision:

- Add-on activation. A new signed license file arrives, Core verifies it, then applies the manifest migrations tagged for that add-on in one transaction and records the new `schemaVersion`. A failure rolls back and leaves the module at its previous version.
- Upgrade. Back up first, apply pending migrations for Core and each installed module in dependency order, verify the license still covers each module, then boot. A failed migration rolls back that module and boots the app read-only with the failure in `/api/health`.

**Consequences:** Modules can be sold and enabled without a redeploy. Later add-ons have a defined path to get their tables; without this flow a purchased add-on has nowhere to write. Compatibility is explicit: a module declares `builtForCore` and `requires: [{ id, range }]`, and Core refuses to install or boot a mismatch instead of failing at runtime.

**Rejected:** Env-only toggles (no sales record, restart required), dynamic code loading (ADR-002), add-on features that reuse base tables with nullable columns (schema drift and unclear ownership).

## ADR-011: Content publishes publicly, CRM messages directly

**Status:** Accepted.

**Context:** Both modules could claim "campaigns". The site sells content automation and CRM separately.

**Decision:** Content owns campaigns, posts, calendar, and public channel publishing. CRM owns segments and direct messages to customers. Both use Core transport where applicable.

**Consequences:** Clear sales story, no duplicate campaign engine. A "campaign" in Content is not a broadcast in CRM.

**Rejected:** One shared campaign engine (couples two independently sold modules).

## ADR-012: Tables are truth, events are notifications, outbox for external

**Status:** Accepted.

**Context:** The current Sales service emits in memory after commit. A crash loses stock and CRM updates.

**Decision:** Internal consistency is achieved by synchronous port calls inside the transaction. External effects go through an outbox row written in the same transaction. Internal events are post-commit, at-most-once notifications: a consumer may invalidate a view or refresh a projection, never write a business record. There is no internal dedupe requirement. Dedupe applies to inbound webhooks and outbox delivery.

**Consequences:** No silent divergence, because anything that must survive is written in a transaction or derived through a port. CRM total spend and the customer timeline are `OrderPort` reads, not event-fed tables. Consumers stay simple: a lost notification costs a stale screen, not lost data.

**Rejected:** Event sourcing (overkill), in-memory only (loses work), exactly-once (not achievable over HTTP), at-least-once internal events with consumer dedupe (a dedupe table and retry machinery for no durable gain).

## ADR-013: Core renders the shell, modules supply the data

**Status:** Accepted.

**Context:** The requirement states Core is the core interactive UI.

**Decision:** Core owns layout, nav, auth gate, permissions, error and empty states, search, and one dashboard summary card per module. Modules register nav items and their card, and compute their own numbers.

**Consequences:** One consistent UI. Core cannot become a reporting engine. Summary card contracts must be stable.

**Rejected:** Each module ships its own shell (inconsistent), Core computes all KPIs (second analytics store).

## ADR-014: Core orchestrates the party merge through a synchronous port

**Status:** Accepted.

**Context:** CRM detects duplicates. Sales orders, chatbot conversations, and warehouse references all store `party_id`. If CRM rewrote those tables it would be a cross-module writer (ADR-002, `03-non-goals.md`). If the repoint ran from an event, a crash between modules would leave two ids pointing at one person with no retry, and internal events are at-most-once (ADR-012).

**Decision:** Core owns merge execution. CRM records a `crm_merge_candidates` row and calls `PartyMergePort.merge(fromId, toId)`. Core opens one transaction, writes `core_party_merges`, sets `core_parties.merged_into_id`, and calls `repoint(fromId, toId, tx)` on every installed module that stores party references. Each implementation updates only its own tables and is idempotent. Core commits, then emits `core.party.merged` as a notification.

**Consequences:** One writer, one transaction, all-or-nothing. A missing module is skipped, so a merge works with whatever is installed. Every module that stores `party_id` must implement `PartyMergePort`, which is a manifest obligation. Historical rows keep `merged_into_id` resolution at read time; no destructive delete.

**Rejected:** CRM executes the merge (cross-module writes), event-driven repoint (data divergence on crash, no retry), hard delete of the losing party (breaks history and audit).

## ADR-015: Licensing is a signed file checked at boot

**Status:** Accepted.

**Context:** Modules are sold per install. A license server adds a runtime dependency the client did not ask for, and most clients have no reliable outbound network for it.

**Decision:** `license.json` is Ed25519-signed and contains install id, issued-at, expiry, licensed module ids, and licensed add-on ids. The public key is embedded in Core; the private key stays offline. Core verifies the signature at boot and on add-on activation, then writes `core_licenses`. No phone-home, no license server, no per-request check.

**Consequences:** Works offline, survives a domain change, no runtime dependency. Failure mode is soft: Core boots, unlicensed modules and add-ons stay disabled, and `/api/health` reports an invalid or expired license. Be honest in the contract: a client with root can bypass the check. The license is a commercial and upgrade mechanism, not a technical lock.

**Rejected:** Online activation (needs connectivity at boot, adds an outage mode), machine-binding fingerprint (breaks on the VPS move every client eventually does), no license at all (no record of what was sold).

## ADR-016: TAKTIS owns the Meta app, clients connect their own WABA

**Status:** Accepted.

**Context:** WhatsApp is the only messaging channel in the MVP. Meta requires a business app, app review, and a verified business to send template messages. Asking each client to create and maintain their own Meta app is unrealistic for a UMKM owner.

**Decision:** TAKTIS operates one Meta app for the product. Each client onboards their own WhatsApp Business Account through Meta embedded signup, which returns the WABA id, phone number id, and a token Core stores per install. TAKTIS manages app-level configuration and template submission; the client owns their number and their message content. Accept the vendor dependency explicitly.

**Consequences:** Onboarding is one flow, not a Meta developer tutorial. Cost: TAKTIS carries the app review, the policy surface, and the breakage when Meta changes an API. A Meta suspension affects every client at once, so template compliance and the 24-hour window rule are product requirements, not suggestions. Recovery is documented per client: reconnect the WABA without losing conversation history.

**Rejected:** Each client brings their own Meta app (support burden, most clients cannot complete it), a third-party BSP in the middle (an extra vendor and margin loss, revisit only if Meta policy forces it).

## ADR-017: Warehouse owns locations, one default in the base

**Status:** Accepted.

**Context:** Stock, reservations, and stock movements were written without any location concept, yet the warehouse promise is "what you have and where it went".

**Decision:** `wh_locations` is a Warehouse table. `wh_stock_levels`, `wh_stock_movements`, and `wh_reservations` carry `location_id`. The base install creates one default location and the UI does not ask about locations. Zero-config for a single-store client. Extra locations are rows and a P3 add-on, not a schema change.

**Consequences:** A single-store client never sees the concept. A growing client turns it on without a migration. Every stock read and write passes `locationId` explicitly; no module stores a location name. Reporting groups by location.

**Rejected:** No location column, added later (a migration on live stock data, ambiguous historical movements), locations owned by Core (Warehouse owns quantity and its dimensions).

## ADR-018: Module and Core versions are pinned by semver ranges

**Status:** Accepted.

**Context:** Modules ship separately and Core evolves. A module built against an older kernel can call a port whose signature changed, and the failure appears at runtime in front of a client.

**Decision:** Each manifest declares `version`, `builtForCore`, and `requires: [{ id, range }]`. Core checks the range on install, on add-on activation, and at boot. A mismatch blocks install or boots read-only with a clear message in `/api/health`. Migrations are tagged with the module version that introduced them, and upgrades run in dependency order.

**Consequences:** No silent incompatibility. A Core upgrade can require module upgrades, which must be packaged and tested together. This is the cost of independent module sales; the alternative is a runtime crash on a client server.

**Rejected:** No version check (runtime failures), lockstep releases of every module with Core (removes the independent-sale model).

## ADR-019: Warehouse provides a read-only LocationPort

**Status:** Accepted.

**Context:** Every stock read and write takes `locationId`, but no port exposed the default location id, and no module may read `wh_locations`. Sales could not reserve stock without either reading a Warehouse table or hard-depending on Warehouse, which contradicts its independent sale.

**Decision:** Warehouse provides `LocationPort` with `default()` and `list()`, both read-only and both returning `PortResult`. Sales, Production, and Chatbot consume it. The null adapter returns `{ ok: false, reason: 'unavailable' }`; a consumer then degrades to its documented no-stock path. Modules never store a location name.

**Consequences:** Sales and Chatbot stay sellable without Warehouse. One more port to keep stable. The default location remains a Warehouse row, not a Core setting.

**Rejected:** Sales hard-depends on Warehouse (removes an independent sale); default location id stored in `core_businesses` (Core writes Warehouse's dimension); direct read of `wh_locations` (breaks the ownership rule).

## ADR-020: Build conventions for the MVP

**Status:** Accepted.

**Context:** The build plan freezes a small number of conventions that would be expensive to change once 91 packages depend on them. The baseline contradicts several of them, so they are recorded here rather than left to the first implementer.

**Decision:** The following hold for every module.

1. IDs are UUIDv4 text from `crypto.randomUUID()`. No timestamp-derived ids.
2. Timestamps are ISO-8601 UTC strings with milliseconds. Rendering uses the business timezone, storage does not.
3. Money is integer IDR everywhere, including stored columns, computed totals, and API payloads. No floats.
4. Phones normalize to E.164 with `+62` as the default country in exactly one kernel function.
5. Every boundary validates with Zod. No hand-rolled shape checks.
6. The layout is `src/core` and `src/modules/<id>`, matching the baseline. There is no `src/kernel`.
7. The baseline's UI shell and page routes are kept; its data layer, schema, ids, and timestamps are replaced rather than extended.
8. Parties live in `core_parties`. CRM keeps a profile row that references a party and never owns the identity.
9. Runtime is Node 22, pinned in `.nvmrc`, matched by the container. `better-sqlite3` 11.x does not build on Node 26.
10. The generated module registry is the only core file allowed to import module code. It is generated, never edited by hand.
11. Package branches merge into `phase/<n>`; one pull request per phase goes to `main` at the gate. Ten pull requests, not ninety-one.

**Consequences:** The baseline's `crm_customers` table is dropped when CRM becomes party-aware. Timestamp ids and integer epoch columns are rewritten by the kernel and module schema packages, not patched in place. The plan's 67 package-day estimate is optimistic because P1 is construction rather than extension.

**Rejected:** Keeping integer epoch timestamps (loses sub-second ordering, contradicts the storage rule); extending the baseline's schema incrementally (inherits the mutations the spec forbids); renaming `src/core` to `src/kernel` (import churn with no functional gain).

## ADR-021: Tx-scoped port methods are synchronous

**Status:** Accepted. Supersedes the return type, not the shape, of the P0.5 port contracts.

**Context:** `withTx` is synchronous because a `better-sqlite3` connection is shared and a transaction must not span an `await`. P0.5 declared every mutating port as `Promise<PortResult<T>>`, which makes it impossible to call a port inside one transaction: the merge in P1.6 must repoint several modules and roll every one of them back if one fails, and a promise cannot be awaited inside `withTx`.

**Decision:** A port method that takes `tx: Tx` returns its `PortResult` synchronously. No such method awaits. Read-only port methods keep the promise, because a consumer may not know whether the provider is local. `PartyMergePort.repoint` returns `number`, the count of repointed rows, so the merge log can record it.

**Consequences:** Any port call that needs the network or the filesystem outside a short local write belongs in the outbox, not in the transaction. Messaging, payment, and file ports therefore record a pending row inside `tx` and do the slow work after commit. This matches the standing rule in the phase plans.

**Rejected:** Making `withTx` async (loses transactionality on a shared connection); letting the merge run outside one transaction (a half-merged customer is worse than a failed merge).

## ADR-022: License issuance is offline, the issuer dashboard is deferred

**Status:** Accepted.

**Context:** TAKTIS ships signed Ed25519 licenses per install. The first clients need issuance, renewal, and a record of who holds what. A web dashboard is the obvious long-term answer, but it is a second product: admin auth, hosting, uptime, backups, and a customer database. It also pushes toward installs phoning home, which contradicts ADR-001. Two gaps are real but separate: a license file is not bound to one deployment, and offline verification cannot revoke a delivered license.

**Decision:** Issue licenses with `scripts/license-issue.ts` and keep an append-only ledger in `docs/licenses/ledger.json`, both offline. The private key lives on the operator workstation, never in the repository, an image, or a service database. Build the issuer dashboard only when one of two triggers is met: 20 or more active installs, or a piracy or revocation problem that expiry renewal cannot handle. The dashboard is tracked in GitHub issue #1 and must be a separate issuer service that client installs never depend on.

**Consequences:** No uptime risk for clients and no customer data outside a private repo. Renewal is manual and error-prone at volume, which is the accepted cost until the trigger. Install binding and remote revocation stay unsolved by design; expiry plus renewal is the only lever. Rotating the public key invalidates every outstanding license, so it is a release event.

**Rejected:** A dashboard now (premature product with a security surface and no clients); phone-home licensing (breaks offline operation and the single-tenant promise); binding licenses to a machine hash in 0.1.0 (adds support burden before there is a piracy signal).
