# Module 02: Production and Assembly

Sellable only with Warehouse. The one module with a hard dependency.

## Purpose

Turns materials into finished goods. Defines what a product is made of, reserves materials for a batch, tracks stages from queued to completed, and reports the finished quantity into stock.

## Position

| Property | Value |
|---|---|
| Hard dependency | Core and Warehouse (`requires: [{ id: 'core' }, { id: 'warehouse' }]`) |
| Provides | no shared port in the base |
| Consumed by | Warehouse (output intake), Sales (margin reference, optional) |
| Sellable | yes, with Warehouse |

## Owns

- one active bill of materials per product
- batch lifecycle
- material reservation for a batch
- stage pipeline and transition history
- output intake and material consumption on completion
- actual output quantity per batch
- notes per stage, attachments behind a later add-on

## Does not own

- product catalog or price (Core)
- stock quantity or stock location (Warehouse)
- orders, customers, payment (Sales)
- supplier purchasing (Warehouse)
- payroll, labor cost, overhead accounting (future Finance module)
- content or marketing (Content)

## Tables

| Table | Purpose |
|---|---|
| `prod_boms` | product id, active, yield note |
| `prod_bom_lines` | bom id, component product id, qty, scrap percent, unit |
| `prod_batches` | batch code, output product id, target qty, due date, assignee, stage, timestamps. PR-06 adds `cost_idr` and `costed_at` as add-on columns |
| `prod_batch_materials` | batch id, component product id, planned qty, reserved qty, consumed qty |
| `prod_stage_logs` | batch id, from stage, to stage, actor, note, time |

Add-on tables, applied only when licensed:

| Table | Arrives with |
|---|---|
| `prod_stage_attachments` | stage attachments later add-on |

PR-06 batch costing is not a separate table. It arrives with the batch costing add-on as two columns on `prod_batches`, from `drizzle/production/0003_costing.sql`: `cost_idr` INTEGER, null or at least 0, and `costed_at` TEXT, both nullable.

## Features

| ID | Feature | Phase | Acceptance |
|---|---|---|---|
| PR-01 | Batch creation | P1 | Create from a product with a BOM, target qty, due date, assignee. Batch code unique per business |
| PR-02 | BOM per product | P1 | One active BOM per product, components from Core products, quantity and scrap percent. Editing replaces lines, no version history |
| PR-03 | Material reservation on start | P1 | Starting a batch reserves planned quantities through `StockPort` in one transaction. Insufficient stock blocks the start with a typed error |
| PR-04 | Stage pipeline | P1 | Stages queued, in progress, QC, completed, cancelled. Every transition logged with actor and time. Cannot skip backwards without a reason |
| PR-05 | Output intake on completion | P1 | Completion consumes reserved materials and receives the output quantity in one transaction. Replaying completion does not double count |
| PR-06 | Batch material costing | P2 | Cost equals consumed quantity times HPP at completion, stored immutably. Add-on only |
| PR-07 | Stage board | P1 | One list grouped by stage with stage buttons, cards show product, quantity, due date, assignee, overdue highlight. No drag board |
| PR-08 | Yield and scrap | P1 | Record one actual output quantity at completion. Variance against target is computed and shown. No separate scrap ledger or reason code |
| PR-09 | Work instructions | P3 | Attachment or note per stage. Later add-on, uses Core files |
| PR-10 | Production calendar | P3 | Capacity view by day and assignee. Later add-on |
| PR-11 | Subcontract tracking | P3 | External processor, sent and returned quantities, cost. Later add-on |

## Ports provided

None in the base. If Sales needs production status later, add `ProductionPort` with `getBatchStatus` and `listByProduct`.

## Ports consumed

`CatalogPort`, `StockPort`, `PartyMergePort` (if any party reference is added later), `NumberingPort`, `FilePort`, `AuditPort`. Assignees are Core users resolved by the shell, not parties.

## Events

Produced: `production.batch.started`, `production.stage.changed`, `production.batch.completed`. All post-commit notifications.
Consumed: none.

## Stack

| Layer | Choice | Note |
|---|---|---|
| UI | Server components for lists, stage buttons on the batch row | no drag library, no kanban dependency |
| BOM | Normalized lines, not JSON | replaces `materials_json` in the current repo |
| Reservation | `StockPort` inside the start transaction | consistent with stock |
| Costing | Integer IDR, HPP snapshot from Core at completion | add-on, no floating point |
| Attachments | `FilePort` | later add-on |
| Tests | `node:test`, invariants on double completion and partial reservation | |

## Integration points

| Counterpart | Mechanism | Contract |
|---|---|---|
| Warehouse | `StockPort.reserve`, `consume`, `receive` | atomic with the stage transition |
| Core | Catalog, files, numbering, scheduler, audit | ports |
| Sales | none in the base. Later `ProductionPort` for made-to-order status | optional |
| Dashboard | Widget: active batches, overdue batches | module computes |

## Non-goals

| Do not implement | Belongs to |
|---|---|
| Product master or pricing | Core |
| Stock levels, locations, or stock-in | Warehouse |
| Selling finished goods | Sales |
| Customer records | Core plus CRM |
| Payroll or labor accounting | future Finance module |
| Content or marketing | Content |
| Supplier management | Core party plus Warehouse stock-in |

## Resolved questions

1. Starting a batch requires full material availability. Partial with backorder is a later add-on, not the base.
2. Scrap percent is per BOM line as planned; actual output is one number at completion.
3. Completion is manual and does not require a QC pass in the base. QC is a stage, not a gate.

## Acceptance checklist

- [ ] Install Production without Warehouse is blocked by the manifest with a clear message
- [ ] Starting a batch with insufficient stock is blocked and writes nothing
- [ ] Completing a batch consumes materials and adds output exactly once
- [ ] Stage log has one row per transition and cannot be edited
- [ ] Actual output below target shows a variance at completion
