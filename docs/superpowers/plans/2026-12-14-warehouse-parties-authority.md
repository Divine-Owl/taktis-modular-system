# Warehouse, Parties & Authority Layer Implementation Plan (#5 & #7)

**Goal:** Add Core-owned supplier SKU prefixes and per-product packaging/restock config, open `/api/parties` to suppliers, add prefix-resolution and fuzzy name/duplicate suggestion endpoints, make `POST /api/warehouse/receipts` atomic with inline supplier/prefix/product creation, and emit audit logs + one combined owner outbox alert when `staff` modifies master data.

**Architecture:** Option A — Core owns `core_supplier_prefixes` and `core_products` packaging columns (`min_qty`, `pack_label`, `units_per_pack`), while Warehouse consumes them and runs atomic SQLite transactions for receipts. A shared Core authority helper writes `core_audit_logs` and fires a single combined `NotificationPort.alert` per submission when `actor.role !== 'owner'`.

**Tech Stack:** TypeScript, SQLite (`better-sqlite3`), Drizzle SQL migrations, Next.js App Router API routes, Node built-in test runner.

**Spec:** `docs/superpowers/specs/2026-12-14--backend-completion-design.md` (Section 5.2)

**Global Constraints:**
- `staff` is never blocked from creating suppliers, binding prefixes, or registering products inline.
- `actor.role !== 'owner'` triggers **one combined** `NotificationPort.alert` per submission inside the transaction; `actor.role === 'owner'` triggers zero alerts.
- Case-insensitive SKU uniqueness on `core_products`.

**Review Focus:**
- Longest-prefix matching (`MTA-SUB-` wins over `MTA-`) and unknown-prefix `{ matched: false, suggestedPrefix }`.
- Duplicate SKU rejection regardless of letter case (`mta-01` vs `MTA-01`).
- Atomic rollback if any line in `POST /api/warehouse/receipts` fails (inline supplier/prefix must not persist on error).
- Single combined owner alert when `staff` creates supplier + binds prefix + creates product in one receipt request.

---

### Task 1: Core Migration `0008_prefixes_packaging.sql` & Case-Insensitive SKU Uniqueness
- **Create:** `drizzle/core/0008_prefixes_packaging.sql`
- **Modify:** `src/core/db/schema/core.ts`, `src/core/catalog/`
- **Test:** `tests/core/prefixes-packaging-schema.test.ts` (Create)
- **Interfaces:**
  - Produces: `core_supplier_prefixes` table, `core_products` columns (`min_qty`, `pack_label`, `units_per_pack`), case-insensitive SKU index

1. **Write failing test** in `tests/core/prefixes-packaging-schema.test.ts` verifying `core_supplier_prefixes` exists, `core_products` accepts `min_qty`, `pack_label`, `units_per_pack`, and inserting `mta-001` after `MTA-001` fails with a unique constraint error.
2. **Run test to verify it fails:** `node --import tsx --test tests/core/prefixes-packaging-schema.test.ts` (expected: missing table/columns).
3. **Implement minimal code:** Create `drizzle/core/0008_prefixes_packaging.sql` and update `src/core/db/schema/core.ts` and catalog product creation helpers.
4. **Run test to verify it passes:** `node --import tsx --test tests/core/prefixes-packaging-schema.test.ts` (expected: pass).
5. **Commit:** `git add drizzle/core/0008_prefixes_packaging.sql src/core/db/schema/core.ts src/core/catalog tests/core/prefixes-packaging-schema.test.ts && git commit -m "feat(core): add supplier prefixes and product packaging schema"`

### Task 2: Authority & Combined Owner Alert Helper
- **Create:** `src/core/notifications/staff-master-data-alert.ts`
- **Modify:** `src/core/ports/notification.ts`
- **Test:** `tests/core/staff-alert.test.ts` (Create)
- **Interfaces:**
  - Consumes: `NotificationPort`, `core_audit_logs`
  - Produces: `recordMasterDataChange(sqlite, notifications, tx, { actor, actions })`

1. **Write failing test** in `tests/core/staff-alert.test.ts` asserting:
   - `staff` passing 2 actions (`supplier_created`, `prefix_bound`) writes 2 `core_audit_logs` rows and 1 combined `core_outbox` alert row.
   - `owner` passing the same actions writes 2 `core_audit_logs` rows and 0 `core_outbox` rows.
2. **Run test to verify it fails:** `node --import tsx --test tests/core/staff-alert.test.ts` (expected: module not found).
3. **Implement minimal code:** Add `'master_data_changed'` alert kind to `src/core/ports/notification.ts` and implement `recordMasterDataChange` in `src/core/notifications/staff-master-data-alert.ts`.
4. **Run test to verify it passes:** `node --import tsx --test tests/core/staff-alert.test.ts` (expected: pass).
5. **Commit:** `git add src/core/ports/notification.ts src/core/notifications/staff-master-data-alert.ts tests/core/staff-alert.test.ts && git commit -m "feat(core): add audit and combined owner alert helper for staff master-data edits"`

### Task 3: Supplier Creation on Parties API, Prefix Resolution & Fuzzy Suggestions
- **Create:** `src/core/parties/prefixes.ts`, `src/app/api/warehouse/prefixes/resolve/route.ts`, `src/app/api/catalog/suggestions/route.ts`
- **Modify:** `src/core/parties/parties.ts`, `src/app/api/parties/route.ts` (or party creation handler)
- **Test:** `tests/warehouse/prefixes-suggestions.test.ts` (Create)
- **Interfaces:**
  - Consumes: `core_parties`, `core_supplier_prefixes`, `core_products`, `recordMasterDataChange`
  - Produces: `resolveSupplierPrefix(sqlite, sku)`, `suggestProductNames(sqlite, { q, supplierId })`, `POST /api/parties` accepting `type: 'customer' | 'supplier' | 'both'`

1. **Write failing test** in `tests/warehouse/prefixes-suggestions.test.ts` covering:
   - Creating a `supplier` party via `POST /api/parties` (and triggering owner alert if `staff`).
   - Longest-prefix match (`MTA-SUB-9` matches `MTA-SUB-` over `MTA-`) and unknown prefix returning `{ matched: false, suggestedPrefix: 'XYZ-' }`.
   - Fuzzy suggestions returning word/phrase chips from the supplier's products and flagging near-duplicates.
2. **Run test to verify it fails:** `node --import tsx --test tests/warehouse/prefixes-suggestions.test.ts` (expected: missing functions/routes).
3. **Implement minimal code:** Implement `src/core/parties/prefixes.ts`, open `type` in `parties.ts`/API, and add `/api/warehouse/prefixes/resolve` and `/api/catalog/suggestions`.
4. **Run test to verify it passes:** `node --import tsx --test tests/warehouse/prefixes-suggestions.test.ts` (expected: pass).
5. **Commit:** `git add src/core/parties src/app/api tests/warehouse/prefixes-suggestions.test.ts && git commit -m "feat(warehouse): add supplier creation, prefix resolution, and fuzzy name suggestions"`

### Task 4: Atomic Stock Receiving Endpoint (`POST /api/warehouse/receipts`)
- **Create:** `src/app/api/warehouse/receipts/route.ts`
- **Modify:** `src/modules/warehouse/receipts.ts`
- **Test:** `tests/warehouse/receipts-atomic.test.ts` (Create)
- **Interfaces:**
  - Consumes: `resolveSupplierPrefix`, `recordMasterDataChange`, `wh_stock_receipts`, `wh_stock_movements`
  - Produces: `POST /api/warehouse/receipts` accepting `packs`, `unitsPerPack`, `looseUnits`, `costPerUnit`, optional `bindPrefix` (`partyId` or `newSupplier`), and optional `newProducts`

1. **Write failing test** in `tests/warehouse/receipts-atomic.test.ts` verifying:
   - Valid `staff` submission with `newSupplier` + `bindPrefix` + `newProduct` + `packs * unitsPerPack + looseUnits` commits all records atomically and emits 1 combined owner alert.
   - Failing validation on a receipt line rolls back the inline `newSupplier` and `bindPrefix`.
2. **Run test to verify it fails:** `node --import tsx --test tests/warehouse/receipts-atomic.test.ts` (expected: missing route/inline support).
3. **Implement minimal code:** Update `src/modules/warehouse/receipts.ts` and create `src/app/api/warehouse/receipts/route.ts` wrapped in a single SQLite transaction.
4. **Run test to verify it passes:** `node --import tsx --test tests/warehouse/receipts-atomic.test.ts && npm run verify` (expected: pass).
5. **Commit:** `git add src/modules/warehouse/receipts.ts src/app/api/warehouse/receipts/route.ts tests/warehouse/receipts-atomic.test.ts && git commit -m "feat(warehouse): support atomic inline supplier, prefix, and product creation on receipt"`
