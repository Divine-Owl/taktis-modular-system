# Module 01: Warehouse and Stock

Sellable independently. Provides `StockPort` and `PartyMergePort`.

## Purpose

Owns quantity and location. Records every stock movement, keeps on-hand and reserved stock correct, runs stock counts, answers availability for sales, production, and the chatbot, and records supplier stock-in.

## Position

| Property | Value |
|---|---|
| Hard dependency | Core |
| Provides | `StockPort`, `PartyMergePort` |
| Consumed by | Sales (reservation and deduction), Production (materials and output), Chatbot (availability answers) |
| Optional for | Sales, Chatbot |
| Sellable | yes |

## Owns

- stock location master, one default location in the base
- stock level per product and location
- stock movement ledger
- reservations for orders and batches
- stock counts by CSV with variance
- low-stock thresholds and alerts
- supplier stock-in and goods receipt, no purchase order lifecycle in the base
- stock valuation and movement reporting
- barcode scan input

## Does not own

- product identity, name, price, HPP (Core)
- customer or supplier identity (Core)
- orders, payment, margin (Sales)
- BOM or batch state (Production)
- message delivery (Core)
- accounting or cash (future Finance module)

## Tables

| Table | Purpose |
|---|---|
| `wh_locations` | id, name, active. One default row created on install |
| `wh_stock_levels` | product id, location id, on hand, reserved, min stock, updated at |
| `wh_stock_movements` | product id, location id, delta, reason, source type, source id, idempotency key, actor, time |
| `wh_reservations` | ref type, ref id, product id, location id, qty, status, expires at |
| `wh_counts` | count header, location, status, started by, posted at |
| `wh_count_lines` | count id, product id, expected qty, counted qty, variance, reason |
| `wh_stock_receipts` | supplier party id, reference number, received by, received at, note |
| `wh_stock_receipt_lines` | receipt id, product id, qty, unit cost |
| `wh_reservation_lines` | reservation id, product id, location id, qty positive |
| `wh_opening_imports` | file sha256 unique, imported by, imported rows, skipped rows, created at |

Add-on tables, applied only when licensed:

| Table | Arrives with |
|---|---|
| `wh_purchase_orders`, `wh_purchase_order_lines` | purchase order add-on |
| `wh_lots`, `wh_lot_movements` | expiry tracking add-on |

## Features

| ID | Feature | Phase | Acceptance |
|---|---|---|---|
| WH-01 | Stock level and location per product | P1 | Every active product has a level row for the default location. A second location can be added as a row without a migration. Level cannot go negative without an explicit override reason |
| WH-02 | Stock movement ledger | P1 | Every quantity change writes exactly one movement with source and actor. Replaying the same idempotency key does not duplicate |
| WH-03 | Manual adjustment | P1 | Adjustment requires a reason code, writes a movement, and appears in the audit log |
| WH-04 | Stock count by CSV | P1 | Import counted quantities, show expected versus counted and the variance, post as movements, cannot post twice |
| WH-05 | Low-stock alert | P1 | Threshold per product. Alert fires once when crossing below, not on every deduction. Re-arms after restock. Computed inside the movement write |
| WH-06 | Reservation | P1 | Reserve reduces available, not on hand. Release restores. Consume converts the reservation to an outbound movement exactly once. Manual release only, no expiry job |
| WH-07 | Availability read | P1 | `StockPort.getAvailability` returns on hand, reserved, available for a product and location |
| WH-08 | CSV import | P1 | Import opening stock with SKU matching, rejects unknown SKU, reports per-row errors, idempotent by file hash |
| WH-09 | Supplier stock-in and goods receipt | P1 | One form: supplier, reference number, lines. Writes inbound movements and records supplier history. No PO state machine, no partial receipt |
| WH-10 | Stock valuation and movement report | P1 | One table with quantity, HPP, value per location, plus movement history per product, CSV export. No charts. The API pages the table at `?limit=` (default 200, max 1000) and reports `total` and `truncated`; the CSV export is unbounded |
| WH-11 | Barcode scan input | P1 | Scanner input accepted as keyboard wedge into search and forms. Label printing is not built |
| WH-12 | Expiry and batch tracking | P3 | Lot number and expiry per inbound movement, FIFO suggestion, expiry warning job. Add-on only |

## Ports provided

```ts
interface StockPort {
  getAvailability(productId: string, locationId: string): Promise<PortResult<{
    onHand: number; reserved: number; available: number;
  }>>;
  reserve(input: {
    refType: 'sales_order' | 'production_batch';
    refId: string; locationId: string;
    items: Array<{ productId: string; qty: number }>;
    idempotencyKey: string;
  }, tx: Tx): PortResult<{ reservationId: string }>;
  release(reservationId: string, tx: Tx): PortResult<void>;
  consume(reservationId: string, tx: Tx): PortResult<void>;
  receive(input: {
    productId: string; locationId: string; qty: number; reason: string;
    refType: string; refId: string; idempotencyKey: string;
  }, tx: Tx): PortResult<void>;
}

interface PartyMergePort {
  repoint(fromPartyId: string, toPartyId: string, tx: Tx): number;
}
```

## Ports consumed

`CatalogPort` for product existence and unit, `PartyPort` for supplier lookup, `NumberingPort` for receipt numbers, `FilePort` for imports, `AuditPort` on every mutation.

## Events

Produced: `warehouse.stock.low`, `warehouse.stock.adjusted`, `warehouse.stock.received`. All post-commit notifications.
Consumed: none required. Reservation is a synchronous port call, not an event.

## Stack

| Layer | Choice | Note |
|---|---|---|
| UI | Server components for tables, client components for adjustment, count import, and stock-in | shared shell from Core |
| Validation | Shared schema library at the action boundary | quantity must be a positive integer, delta signed |
| Ledger | Append-only `wh_stock_movements`, level row updated in the same transaction | level is a cache of the ledger, rebuildable |
| Concurrency | Transaction plus `busy_timeout`, idempotency key unique index | prevents double deduction |
| Barcode | Keyboard wedge input, no scanner SDK | matches the standalone demo behavior |
| Import | CSV parsed with a small local parser, streamed into rows | no spreadsheet dependency |
| Tests | `node:test` against a temp database, ledger invariants | balance equals sum of movements |

## Integration points

| Counterpart | Mechanism | Contract |
|---|---|---|
| Sales | `StockPort.reserve`, `release`, `consume` inside the order transaction | insufficient stock returns `{ ok: false, reason: 'conflict' }` |
| Production | `StockPort.reserve` on batch start, `consume` plus `receive` on completion | materials out, output in, one transaction |
| Chatbot | `StockPort.getAvailability` | read only, no writes |
| Core merge | `PartyMergePort.repoint` inside the Core merge transaction | updates supplier references only |
| Core notifications | `warehouse.stock.low` event | Core decides channel and copy |
| Core scheduler | Daily low-stock digest | job registered in manifest |

## Non-goals

| Do not implement | Belongs to |
|---|---|
| Product name, price, HPP editing | Core |
| Customer or supplier profile editing or party merge execution | Core |
| Order creation or margin | Sales |
| Production stages or BOM | Production |
| WhatsApp or email sending | Core transport |
| Cash or expense ledger | future Finance module |
| Customer chatbot answers | Chatbot |

## Resolved questions

1. Multi-location: one default location in the base, extra locations are rows and a later add-on. The schema carries `location_id` from day one.
2. Negative stock: hard block by default, override with a reason for admins.
3. Reservation expiry: none in the base. Manual release only. An expiry job is a later add-on if clients ask.

## Acceptance checklist

- [ ] Install with Sales only: no warehouse tables created, sales still works with `stock_verified=false`
- [ ] Confirm the same order twice: stock deducted once
- [ ] Stock count import posts a variance and cannot post twice
- [ ] Low-stock alert fires once, re-arms after restock
- [ ] Ledger sum equals level row for every product after 1,000 random operations
- [ ] Stock-in increases stock at the chosen location and records the supplier
- [ ] Merge two suppliers with Sales and CRM installed: all three modules repoint in one transaction
