# Module 04: Sales and Orders

Sellable independently. Provides `OrderPort`.

## Purpose

Owns the commercial record: what was sold, to whom, at what price, with what fee, and whether it was paid and fulfilled. Computes margin from Core HPP. Does not hold stock and does not hold customer master data.

## Position

| Property | Value |
|---|---|
| Hard dependency | Core |
| Provides | `OrderPort`, `PartyMergePort` |
| Consumed by | Chatbot (order status), CRM (history and spend), Warehouse (reservation) |
| Optional | Warehouse for stock, CRM for relationship history |
| Sellable | yes |

## Owns

- orders and order lines
- order status machine
- price snapshot, fee, HPP snapshot, margin
- payment records and payment status
- invoices and receipts
- shipments and one tracking number
- sales channels and channel fees
- sales and margin reports
- marketplace order ingestion records, add-on only
- returns and refunds, add-on only

## Does not own

- product identity, price master, HPP master (Core)
- stock quantity, location, reservation, movement (Warehouse)
- customer profile, tags, segments, spend (CRM)
- conversation threads (Chatbot)
- content publishing (Content)
- production stages (Production)
- cash book, expenses, general ledger (future Finance module)
- courier or marketplace API clients (Core adapters)

## Tables

| Table | Purpose |
|---|---|
| `sales_channels` | name, type, fee percent, active |
| `sales_orders` | number, party id, channel id, status, gross, fee, net profit, source, timestamps |
| `sales_order_items` | order id, product id, qty, unit price snapshot, unit HPP snapshot, discount |
| `sales_payments` | order id, method, amount, proof file id, gateway ref, status, paid at |
| `sales_shipments` | order id, courier, tracking number, shipped at |
| `sales_invoices` | order id unique, invoice number unique, tax rate bp, tax idr, total idr, issued at |

Add-on tables, applied only when licensed:

| Table | Arrives with |
|---|---|
| `sales_returns`, `sales_return_items` | returns add-on |
| `sales_gateway_charges` | payment gateway add-on |
| `sales_marketplace_orders` | marketplace ingestion add-on |

## Features

| ID | Feature | Phase | Acceptance |
|---|---|---|---|
| SL-01 | Order creation | P1 | Pick party from Core, add products from Core, quantity, price defaults to catalog with owner-only override, discount per line, save as draft |
| SL-02 | Order status machine | P1 | Allowed transitions enforced server-side: draft to confirmed, confirmed to paid, paid to fulfilled, any pre-fulfilled to cancelled. Illegal transition returns 409. No returned state in the base |
| SL-03 | Stock check and reservation | P1 | On confirm, call `StockPort.reserve` in the same transaction with a location. Insufficient stock blocks with a typed conflict. Without Warehouse, sets `stock_verified=false` |
| SL-04 | HPP and fee snapshot | P1 | Line stores unit price and unit HPP at order time. Margin equals price minus HPP minus allocated fee. Recalculation never changes historical orders |
| SL-05 | Channel and fee | P1 | Channel record with fee percent. Order stores the fee amount, not only the percent |
| SL-06 | Payment records | P1 | Record manual transfer with proof upload, amount, date. Overpayment and underpayment flagged. Status derived from total paid |
| SL-07 | Payment gateway | P2 | Create charge through `PaymentPort`, receive callback, verify signature in Core, reconcile to order, idempotent by provider reference. Add-on only |
| SL-08 | Invoice and receipt | P1 | Sequential number from Core, print CSS layout, tax line from settings, reprint produces the same number and content |
| SL-09 | Returns and refunds | P2 | Return lines, optional stock return through `StockPort.receive`, refund record. The order keeps its original status; the return is a separate record. Add-on only |
| SL-10 | Sales and margin reports | P1 | One sales list with totals by period, product, channel, and net margin, CSV export. No charts. Numbers reconcile with order lines |
| SL-11 | Marketplace ingestion | P2 | Normalized order from a Core adapter, dedupe by marketplace order id, stock reserved, channel tagged. Add-on only |
| SL-12 | Order read port | P1 | `OrderPort.getStatus` and `listByParty` return status, paid flag, total, timestamps |
| SL-13 | Quotations | P3 | Quote with expiry, convert to order without re-entering lines. Later add-on |
| SL-14 | Shipments | P1 | One tracking number field per order, editable until fulfilled. Chatbot can answer the tracking number. No courier API |

## Order status machine

```
draft -> confirmed -> paid -> fulfilled
   \         \          \
    cancelled cancelled  cancelled (before fulfilled)
```

Rules:

- Only `confirmed` reserves stock.
- Only `fulfilled` consumes the reservation.
- `cancelled` releases the reservation.
- Payment status is derived from `sales_payments`, not typed by hand.
- Returns exist only with the add-on, as a separate record against a fulfilled order.

## Ports provided

```ts
interface OrderPort {
  getStatus(orderId: string): Promise<PortResult<{
    status: string; paid: boolean; fulfilled: boolean;
    total: number; updatedAt: string;
  }>>;
  listByParty(partyId: string, limit: number): Promise<PortResult<Array<{
    orderId: string; status: string; total: number; createdAt: string;
  }>>>;
}

interface PartyMergePort {
  repoint(fromPartyId: string, toPartyId: string, tx: Tx): number;
}
```

## Ports consumed

`CatalogPort`, `PartyPort`, `StockPort`, `PaymentPort`, `MessagingPort`, `NumberingPort`, `FilePort`, `AuditPort`, `SchedulerPort`.

## Events

Produced: `sales.order.created`, `sales.order.confirmed`, `sales.order.paid`, `sales.order.fulfilled`, `sales.order.cancelled`. All post-commit notifications. No `sales.order.returned`; the returns add-on writes its own record.
Consumed: none.

## Stack

| Layer | Choice | Note |
|---|---|---|
| UI | Server components for lists, client components for the order form and payment | shared shell |
| Money | Integer IDR, rounding policy in Core | no floating point for totals |
| Transaction | Order write plus stock reservation in one transaction | correctness requirement |
| Invoice | Print CSS, no PDF library | browser print to PDF is enough |
| Gateway | Core adapter, Sales state machine | manual transfer is the default path, add-on for gateway |
| Marketplace | Core adapter normalizes, Sales ingests | Sales never signs provider requests |
| Tests | `node:test`, status transition matrix, double confirmation | |

## Integration points

| Counterpart | Mechanism | Contract |
|---|---|---|
| Core | catalog, party, numbering, files, messaging, audit | ports |
| Core merge | `PartyMergePort.repoint` | updates order party references in the Core merge transaction |
| Warehouse | reserve, release, consume | same transaction, typed conflict |
| CRM | `OrderPort` | CRM computes spend and history on demand |
| Chatbot | `OrderPort.getStatus`, tracking number | read only |
| Payment provider | `PaymentPort` | callback verified in Core, add-on |
| n8n | outbound webhook on order events | signed, retried |

## Non-goals

| Do not implement | Belongs to |
|---|---|
| Stock levels, locations, or movements | Warehouse |
| Product or HPP master | Core |
| Customer profile, segments, spend | CRM |
| Conversation threads or FAQ | Chatbot |
| Content publishing | Content |
| Production scheduling | Production |
| Cash book, expenses, tax filing | future Finance module |
| Marketplace API client code | Core adapter |
| Courier API client code | Core adapter |

## Resolved questions

1. Price override is owner-only by default, a permission bit for staff later.
2. Confirmation does not require payment first. The order form allows immediate payment recording.
3. Returns do not restore stock automatically. The add-on has a per-line resellable checkbox.

## Acceptance checklist

- [ ] Confirm order without Warehouse: succeeds with `stock_verified=false`
- [ ] Confirm with insufficient stock: blocked, no partial writes
- [ ] Confirm twice: one reservation, one deduction
- [ ] Confirm without an explicit location fails validation instead of guessing
- [ ] Historical order margin unchanged after product HPP changes
- [ ] Illegal status transition returns 409
- [ ] Invoice number sequence has no gaps or duplicates under concurrent requests
