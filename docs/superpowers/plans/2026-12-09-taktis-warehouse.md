# TAKTIS Warehouse: Phase 2 implementation plan

Source of truth: `docs/modules/01-warehouse.md`, `docs/02-integrations.md`,
`docs/04-decisions.md` ADR-017 and ADR-019, and section 4 of
`docs/superpowers/plans/2026-12-09-taktis-mvp-orchestration.md`.

Standing rules are the same as the Core plan. One addition: this module owns
the only stock truth. No other module may hold a stock column or compute
availability.

Every package ends with `npm test <file>` and `npm run typecheck` in the Podman
Node 22 image with `--cpus=4`.

---

## P2.1 Schema, locations, levels

Spec: `docs/modules/01-warehouse.md` tables WH-01; ADR-017, ADR-019.

Files: `src/modules/warehouse/schema.ts`, `src/modules/warehouse/locations.ts`, `src/modules/warehouse/ports/location.ts`, `drizzle/warehouse/0001_init.sql`, `tests/warehouse/schema.test.ts`.

Steps:

1. Tables: `wh_locations`, `wh_stock_levels(location_id, product_id, on_hand, reserved, min_stock)`,
   `wh_stock_movements`, `wh_reservations`, `wh_reservation_lines`, `wh_counts`,
   `wh_count_lines`, `wh_stock_receipts`, `wh_stock_receipt_lines`. Names follow
   `docs/modules/01-warehouse.md`; `min_stock` on the level row is the
   per-product-per-location threshold, so there is no separate `wh_thresholds`
   table. The baseline `wh_products` table is gone: product identity and HPP
   live in `core_products`.
2. `wh_stock_levels` has a composite primary key `(location_id, product_id)` and
   FKs to Warehouse's own locations and to `core_products.id`.
3. Install creates exactly one location named `Gudang Utama` and inserts a
   level row for every active product with zero quantities. The migration does
   it, so a Core-only to Warehouse install works through `installModule` with no
   module-specific hook.
4. `LocationPort.default` returns that row; `list` returns active locations.
5. A second location is a row plus level rows, never a schema change.

Tests: the six assertions named in the orchestration plan.

Exit: `npm test tests/warehouse/schema.test.ts`.

## P2.2 Movement ledger and idempotency

Spec: WH-02.

Files: `src/modules/warehouse/ledger.ts`, `tests/warehouse/ledger.test.ts`.

Steps:

1. `postMovement(tx, input)` inserts into `wh_movements` and updates
   `wh_stock_levels.on_hand` in the same transaction.
2. `wh_movements.idempotency_key` is unique; a replay returns the stored movement
   without a second write.
3. A movement that would take `on_hand` below zero is rejected with
   `PortResult` conflict at the service layer.
4. Reservations do not touch `on_hand`; they touch `reserved`.

Tests: level equals the sum of movements after a randomized sequence; replay
writes once; failed write leaves no movement and no level change; negative
adjustment below zero rejected.

Exit: `npm test tests/warehouse/ledger.test.ts`.

## P2.3 Adjustments and CSV stock count

Spec: WH-03, WH-04.

Files: `src/modules/warehouse/adjustments.ts`, `src/modules/warehouse/counts.ts`, `tests/warehouse/counts.test.ts`.

Steps:

1. Adjustments require a reason from a fixed list and write one movement plus
   one audit row.
2. A stock count imports expected and counted quantities, computes variance,
   and posts once on commit.
3. The import records the file SHA-256; the same hash cannot post twice.
4. Variance sign is `counted - expected`.

Tests: the four assertions named in the orchestration plan.

Exit: `npm test tests/warehouse/counts.test.ts`.

## P2.4 Reservations and StockPort

Spec: WH-06, WH-07; `docs/02-integrations.md` `StockPort` signature.

Files: `src/modules/warehouse/reservations.ts`, `src/modules/warehouse/ports/stock.ts`, `tests/warehouse/reservations.test.ts`.

Steps:

1. `reserve` checks availability for every line, inserts one reservation and
   its lines, and increments `reserved` atomically.
2. Two concurrent reserves for the same stock produce one success and one
   `{ ok: false, reason: 'conflict' }`.
3. `release` decrements `reserved`. `consume` posts one outbound movement,
   decrements `on_hand` and `reserved`, and marks the reservation consumed.
4. `receive` posts an inbound movement with the given reason and reference.
5. Every call requires `locationId`; the port never guesses a location.
6. Replaying a reservation key returns the same reservation id.

Tests: the seven assertions named in the orchestration plan.

Exit: `npm test tests/warehouse/reservations.test.ts`.

## P2.5 Low-stock alerts

Spec: WH-05; ADR-012 owner alerts.

Files: `src/modules/warehouse/alerts.ts`, `tests/warehouse/alerts.test.ts`.

Steps:

1. Threshold per product per location, defaulting from settings.
2. Alert fires on the edge: available crosses from at or above to below.
3. Further deductions do not refire; restocking above re-arms.
4. Delivery goes through `NotificationPort`, never directly through messaging.

Tests: the four assertions named in the orchestration plan.

Exit: `npm test tests/warehouse/alerts.test.ts`.

## P2.6 Opening stock import and barcode input

Spec: WH-08, WH-11.

Files: `src/modules/warehouse/import.ts`, `src/app/(app)/warehouse/**`, `tests/warehouse/import.test.ts`.

Steps:

1. CSV columns: SKU, quantity, optional location name, optional note. Row
   errors are collected and the valid rows still commit; the import header row
   records the file hash in `wh_opening_imports`.
2. Unknown SKU is reported per row and skipped; valid rows commit.
3. The import is keyed by file SHA-256 and cannot run twice.
4. Barcode input is a keyboard-wedge field that resolves an exact barcode and
   focuses the product row.

Tests: the four assertions named in the orchestration plan.

Exit: `npm test tests/warehouse/import.test.ts`.

## P2.7 Supplier stock-in

Spec: WH-09.

Files: `src/modules/warehouse/receipts.ts`, `src/app/(app)/warehouse/receipts/**`, `tests/warehouse/receipts.test.ts`.

Steps:

1. A receipt has a supplier party id, a location, a reference, and lines. The
   supplier is validated against `core_parties` (type supplier or both, not
   merged); `PartyPort` as documented has no get-by-id method, so Warehouse reads
   the Core row instead of widening that contract.
2. Commit writes one inbound movement per line and links the receipt.
3. Duplicate reference plus idempotency key is rejected.
4. No purchase order state machine exists.

Tests: the four assertions named in the orchestration plan.

Exit: `npm test tests/warehouse/receipts.test.ts`.

## P2.8 Valuation and movement report

Spec: WH-10.

Files: `src/modules/warehouse/reports.ts`, `tests/warehouse/reports.test.ts`.

Steps:

1. Stock value is `on_hand * core_products.hpp_idr` per location.
2. Movement history per product is ordered by time then by id.
3. CSV export matches the on-screen table byte for byte in the numeric columns.
4. No charts, no time series.

Tests: the four assertions named in the orchestration plan.

Exit: `npm test tests/warehouse/reports.test.ts`.

## P2.9 Warehouse UI, manifest, card

Spec: `docs/00-architecture.md` section 8.

Files: `src/modules/warehouse/manifest.ts`, `src/app/(app)/warehouse/**`, `tests/warehouse/manifest.test.ts`.

Steps:

1. Manifest declares permissions, nav, one dashboard card, jobs, produced and
   consumed events, and provided ports `StockPort`, `LocationPort`,
   `PartyMergePort`.
2. The card reads low-stock count and stock value from Warehouse, not Core.
3. `PartyMergePort.repoint` updates `wh_receipts.supplier_party_id` and is
   idempotent.
4. Permission denied hides row actions and the route returns 403.

Tests: the five assertions named in the orchestration plan.

Exit: `npm test tests/warehouse/manifest.test.ts`.

## P2.10 Gate G2

Spec: `docs/03-non-goals.md` stock and location boundaries.

Files: `tests/gates/g2.test.ts`, `docs/superpowers/plans/gates/g2.md`.

Steps:

1. Ledger invariant over a randomized sequence of adjustments, receipts, and
   reservations.
2. Double reserve, missing location, low-stock edge, import boundaries.
3. `StockPort` contract test against the real implementation.
4. Run `npm run verify` and `npm run gate:g2`; write the gate report.

Exit: `npm run gate:g2`.
