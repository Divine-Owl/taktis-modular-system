# Backend Completion Design: Modularity, Warehouse/Parties & License Binding

Date: 2026-12-14
Status: Draft (awaiting approval)
Issues: #6, #5 (backend), #7 (backend), #2

## 1. Intent & Goals

Complete all remaining backend work in `taktis-modular-system` so that:
1. Any subset of modules can be enabled cleanly with a single registry, strict `404` route/API guards, and safe null-port fallbacks (#6).
2. Warehouse staff can create suppliers, resolve or bind unknown SKU prefixes, register new products with fuzzy name/duplicate suggestions, and configure packaging/restock thresholds (`minQty`, `packLabel`, `unitsPerPack`) atomically during stock receiving—with audit logging and immediate owner outbox alerts when `staff` modifies master data (#5, #7).
3. Signed license files can be bound to a single deployment via an `installId` claim without breaking existing 0.1.0 licenses (#2).

## 2. Non-Goals & Anti-Goals

- **Non-Goals**: Astryx UI migration and light/dark/mobile styling (#5 frontend, #8), Sales/Production row-form UI (#7 frontend), WhatsApp Cloud API delivery error 130497 (#4), break-glass support access (#3), license issuer dashboard (#1).
- **Anti-Goals**:
  - Do not add multi-tenant `businessId` scoping.
  - Do not import another module's internals; communicate only via Core ports and events.
  - Do not block warehouse staff on the floor waiting for owner approval when adding a supplier, prefix, or product.
  - Do not use hardware fingerprinting (MAC/CPU/disk serial) for `installId`.

## 3. Constraints

- Single Next.js monolith + SQLite WAL (`/data/taktis.db`) + in-process worker.
- Core owns shared master data (`core_products`, `core_parties`) per `docs/00-architecture.md`.
- Two fixed roles in `core_roles`: `owner` (`is_owner = 1`) and `staff`.
- `NotificationPort` delivers owner alerts transactionally via `core_outbox` (no in-app inbox).

## 4. Evaluated Approaches (Supplier, Prefix & Packaging)

- **Option A (Chosen) — Core-Owned Master Data + Atomic Receiving Endpoint**:
  `core_supplier_prefixes` and product packaging/restock columns (`min_qty`, `pack_label`, `units_per_pack`) live in Core. `/api/parties` supports `type: 'supplier' | 'both'`, and `POST /api/warehouse/receipts` accepts optional inline supplier/prefix/product creation in a single SQLite transaction. Preserves transactional consistency and lets Sales/Production read packaging metadata via `CatalogPort` even when Warehouse is disabled.
- **Option B (Rejected) — Warehouse-Owned Prefix/Packaging Tables + Multi-Call Flow**:
  Splits one user action across three non-atomic HTTP calls (`/api/parties` -> `/api/warehouse/prefixes` -> `/api/warehouse/receipts`) and hides packaging metadata from Core.

## 5. Decided Design

### 5.1 Track 1: Modularity Hardening (#6)

1. **Single Module Registry & Nav Ownership**:
   - Consolidate `src/core/modules/registry.ts`, `src/core/manifest/registry.generated.ts`, `src/core/settings/nav.ts` (`MODULE_NAV`), and `src/core/install/install.ts` so enabled + licensed modules come from one source of truth.
   - Derive sidebar navigation items and dashboard summary widgets dynamically from active module manifests.
2. **Route & API Guards**:
   - Add `requireModule(moduleId)` in `src/core/modules/`.
   - In `src/app/(app)/<module>/*` Server Components, `requireModule(moduleId)` calls Next.js `notFound()`.
   - In `src/app/api/<module>/*` and `/api/v1/<module>/*` handlers, `requireModule(moduleId)` returns a `404` JSON response.
3. **Null-Port Fallbacks**:
   - Ensure `src/core/ports/null-adapters.ts` provides safe no-op adapters for `StockPort` (`getAvailability` returns `available: null`, `reserve` is a no-op returning `unverified` so orders confirm with `stock_verified = false`) and `LocationPort` (`default()` / `list()` safe defaults) when `warehouse` is disabled.

### 5.2 Track 2: Warehouse, Parties & Authority Layer (#5 & #7)

1. **Core Schema Additions (`drizzle/core/`)**:
   - `core_supplier_prefixes`: `prefix TEXT PRIMARY KEY` (normalized uppercase, e.g. `MTA-`), `party_id TEXT NOT NULL REFERENCES core_parties(id)`, `created_by TEXT`, `created_at TEXT NOT NULL`.
   - `core_products` new columns: `min_qty INTEGER NOT NULL DEFAULT 0`, `pack_label TEXT`, `units_per_pack INTEGER NOT NULL DEFAULT 1`.
   - Enforce case-insensitive SKU uniqueness on `core_products` (normalized uppercase / `COLLATE NOCASE`).
2. **Parties API (`/api/parties`)**:
   - Remove hard-coded `type: 'customer'`; accept `type: 'customer' | 'supplier' | 'both'`.
3. **Prefix Resolution & Fuzzy Suggestions**:
   - Longest-prefix match: given a scanned SKU (e.g., `MTA-1001`), match the longest registered prefix in `core_supplier_prefixes`. Return `{ matched: true, prefix, supplier }` or `{ matched: false, suggestedPrefix }`.
   - Fuzzy name & duplicate suggestion query: tokenize existing product names under the matched supplier into per-word/per-phrase chips and flag near-duplicate product names before creating a new SKU.
4. **Atomic Stock Receiving (`POST /api/warehouse/receipts`)**:
   - Accept receipt lines (`packs`, `unitsPerPack`, `looseUnits`, `costPerUnit`, `productId` or inline `newProduct`) plus optional `bindPrefix` (`{ prefix, partyId }` or `{ prefix, newSupplier }`).
   - Execute supplier creation, prefix binding, product registration, and stock receipt/movements in one SQLite transaction.
5. **Access, Audit & Owner Alert Layer**:
   - `staff` and `owner` are both permitted to create suppliers, bind SKU prefixes, and register new products inline.
   - Always record mutations in `core_audit_logs` with `actorUserId`.
   - When `actor.role !== 'owner'`, emit **one combined** `NotificationPort.alert(...)` per submission inside the transaction (written to `core_outbox`) summarizing all newly created suppliers, bound prefixes, and created products in that request. Skip alerting when `actor.role === 'owner'`.

### 5.3 Track 3: License `installId` Binding (#2)

1. **Install ID Persistence**:
   - Add `core_meta` key/value table (key `install_id`) generated with `crypto.randomUUID()` on first boot if absent, mirrored to `/data/install-id`.
   - Add `scripts/install-id.ts` CLI to print the local `installId`.
2. **Verification & Enforcement**:
   - Add optional `installId?: string` to `LicenseClaims` (`src/core/license/license.ts`).
   - In `verifyLicense`, if `claims.installId` is present and does not match the local `install_id`, return `valid: false, reason: 'install_mismatch'`. Licenses without `installId` remain valid.
   - On `install_mismatch`, add-on routes return `404` while base modules continue operating, and `/api/health` reports `install_mismatch` without leaking the local `installId`.

## 6. Left to the Builder (Implementation Plan)

- Exact Drizzle migration file numbers in `drizzle/core/` and `drizzle/warehouse/`.
- Concrete unit and integration tests for:
  - Disabled-module `404` responses and standalone `sales` + `chatbot` flows without `warehouse`.
  - Longest-prefix resolution, case-insensitive SKU uniqueness, fuzzy suggestion chips, and atomic inline supplier + prefix + receipt transactions.
  - Combined owner alert emission on `staff` mutations vs. no alert on `owner` mutations.
  - `installId` matching, mismatched (`install_mismatch`), and absent license claims.
