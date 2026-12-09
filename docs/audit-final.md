# Docs-to-code consistency audit

Date: 2026-12-10
Command: `npx tsx scripts/audit-docs.ts`
Exit behavior: 0 when every check is clean, 1 with a readable violation list otherwise.
Status: passed. The audit exits 0 with zero violations on the tree at this commit. The exact output is in section 6.

## Scope

The audit compares shipped code against the current documentation set. It reads only repository files and uses only Node built-ins. It does not import application code, start the database, or call any provider.

## Checks

| # | Check | What it verifies |
|---|---|---|
| 1 | Event names | Every event name found in `src/**/*.ts`, `src/**/*.tsx`, and `drizzle/**/*.sql` appears in `docs/02-integrations.md`. Sources are the module manifests (`eventsProduced`), the core event catalog, literal `event: '...'` values, and `core_outbox event = '...'` SQL predicates. |
| 2 | Ports | Every `export interface *Port` in `src/core/ports/*.ts` is documented in `docs/02-integrations.md`. For ports with a documented interface block, method names are compared in both directions, together with parameter count and whether the return type is a Promise. Full TypeScript type equality is not compared. |
| 3 | Tables | Every table created in `drizzle/<module>/**/*.sql` lives under the module that owns its prefix and appears in that module's `## Tables` section under `docs/modules/`. Missing tables, doc-only tables, and wrong-module documentation are reported. |
| 4 | Feature ids | Every feature id under `src`, `drizzle`, and `tests` matches `^[A-Z]{2}-\d{2}$` and is in the MVP or ADD-ON set parsed from the appendix verdict table in `docs/05-scope-truncation.md`. LATER ids are reported. |
| 5 | Parse integrity | Guards against silent empty parses: the two documentation files exist, the verdict table yields rows for KEEP and LATER, the event catalog and a port interface block are present, and every module documentation file exists. |

The feature verdict sets and their counts are parsed from the documentation table, not hardcoded in the script.

## Results

Run result on 2026-12-10 in Podman on `node:22-bookworm-slim` with `--cpus=4`:

| Check | Checked | Violations | Status |
|---|---|---|---|
| Events | 22 | 0 | pass |
| Ports | 17 | 0 | pass |
| Tables | 71 | 0 | pass |
| Feature ids | 227 occurrences | 0 | pass |
| Parse integrity | 14 assertions | 0 | pass |
| **Total** | | **0** | **pass** |

The first run of this audit failed with 23 violations: 7 port signature drifts
and 16 table documentation gaps. The docs were then reconciled against the code,
not the reverse. In particular:

1. `docs/02-integrations.md` now documents `StockPort.reserve` and
   `StockPort.receive` with the `(input, tx)` argument order, and the four write
   methods plus `PartyMergePort.repoint` as synchronous `PortResult` or `number`
   returns, matching ADR-021.
2. Fifteen created tables were added to their owner module docs. `prod_batch_costs`
   was removed from the Production doc: PR-06 ships as the `prod_batches.cost_idr`
   and `prod_batches.costed_at` columns, not a separate table.
3. The four module docs that repeat the port block (Warehouse, Sales, CRM,
   Chatbot) had stale `Promise` returns on the same methods, and they were
   aligned too, even though the audit does not read those blocks.

No exception was added to silence a real drift. The remaining accepted
exceptions are the seven doc-only LATER tables, the `messaging.send` transport
command, and the G8 test that must name LATER ids to assert their absence.

## Accepted exceptions

| Exception | Scope | Reason |
|---|---|---|
| `messaging.send` | Event check | Internal Core outbox transport command, not a domain event. It is excluded by name from the domain event set. |
| `tests/gates/g8.test.ts` | Feature id check | The deferred-feature guard enumerates LATER ids to assert their absence. The exception is scoped to this one test file and does not permit LATER ids in `src` or `drizzle`. |
| `wh_purchase_orders` | Table check, doc-only | WH-09 full purchase order lifecycle is deferred and documented as a later add-on. |
| `wh_purchase_order_lines` | Table check, doc-only | WH-09 full purchase order lifecycle is deferred and documented as a later add-on. |
| `wh_lots` | Table check, doc-only | WH-12 expiry tracking is a later add-on, not built in this release. |
| `wh_lot_movements` | Table check, doc-only | WH-12 expiry tracking is a later add-on, not built in this release. |
| `prod_stage_attachments` | Table check, doc-only | PR-09 stage attachments is a later add-on, not built in this release. |
| `cnt_post_metrics` | Table check, doc-only | CT-09 post metrics is a later add-on, not built in this release. |
| `cnt_utm_tags` | Table check, doc-only | CT-12 UTM tagging is a later add-on, not built in this release. |
| `AuditPort` | Port method check | Documented by name only in the port matrix. No interface block exists, so method comparison is not possible. |
| `CatalogPort` | Port method check | Documented by name only in the port matrix. No interface block exists, so method comparison is not possible. |
| `ConversationPort` | Port method check | Documented by name only in the port matrix. No interface block exists, so method comparison is not possible. |
| `ExportPort` | Port method check | Documented by name only in the port matrix. No interface block exists, so method comparison is not possible. |
| `FilePort` | Port method check | Documented by name only in the port matrix. No interface block exists, so method comparison is not possible. |
| `MessagingPort` | Port method check | Documented by name only in the port matrix. No interface block exists, so method comparison is not possible. |
| `NotificationPort` | Port method check | Documented by name only in the port matrix. No interface block exists, so method comparison is not possible. |
| `NumberingPort` | Port method check | Documented by name only in the port matrix. No interface block exists, so method comparison is not possible. |
| `PartyPort` | Port method check | Documented by name only in the port matrix. No interface block exists, so method comparison is not possible. |
| `PaymentPort` | Port method check | Documented by name only in the port matrix. No interface block exists, so method comparison is not possible. |
| `SchedulerPort` | Port method check | Documented by name only in the port matrix. No interface block exists, so method comparison is not possible. |
| `SearchPort` | Port method check | Documented by name only in the port matrix. No interface block exists, so method comparison is not possible. |
| `AiPort` | Port method check | Documented by name only in the port matrix. No interface block exists, so method comparison is not possible. |

The four ports with documented interface blocks are `StockPort`, `LocationPort`, `PartyMergePort`, and `OrderPort`. Their method names, parameter counts, and Promise-return shape are compared. Full structural type equality is out of scope for this deterministic audit.

## Exact output

```
$ npx tsx scripts/audit-docs.ts
TAKTIS docs-to-code audit
root: /app
command: npx tsx scripts/audit-docs.ts

[events] Event names documented: 22 checked, 0 violation(s)
  note: accepted event exception messaging.send: internal Core outbox transport command, not a domain event

[ports] Port names and documented methods: 17 checked, 0 violation(s)
  note: AiPort: documented by name only, method comparison not possible
  note: AuditPort: documented by name only, method comparison not possible
  note: CatalogPort: documented by name only, method comparison not possible
  note: ConversationPort: documented by name only, method comparison not possible
  note: ExportPort: documented by name only, method comparison not possible
  note: FilePort: documented by name only, method comparison not possible
  note: MessagingPort: documented by name only, method comparison not possible
  note: NotificationPort: documented by name only, method comparison not possible
  note: NumberingPort: documented by name only, method comparison not possible
  note: PartyPort: documented by name only, method comparison not possible
  note: PaymentPort: documented by name only, method comparison not possible
  note: SchedulerPort: documented by name only, method comparison not possible
  note: SearchPort: documented by name only, method comparison not possible

[tables] Table ownership and module docs: 71 checked, 0 violation(s)
  note: accepted doc-only table wh_purchase_orders: WH-09 full purchase order lifecycle is deferred, documented as a later add-on
  note: accepted doc-only table wh_purchase_order_lines: WH-09 full purchase order lifecycle is deferred, documented as a later add-on
  note: accepted doc-only table wh_lots: WH-12 expiry tracking is a later add-on, not built in this release
  note: accepted doc-only table wh_lot_movements: WH-12 expiry tracking is a later add-on, not built in this release
  note: accepted doc-only table prod_stage_attachments: PR-09 stage attachments is a later add-on, not built in this release
  note: accepted doc-only table cnt_post_metrics: CT-09 post metrics is a later add-on, not built in this release
  note: accepted doc-only table cnt_utm_tags: CT-12 UTM tagging is a later add-on, not built in this release

[features] Feature id format and scope verdict: 227 checked, 0 violation(s)
  note: tests/gates/g8.test.ts: the deferred-feature guard enumerates LATER ids to assert absence
  note: parsed verdicts: 92 total, 83 MVP, 9 LATER
  note: verdict counts: KEEP 38, SIMPLIFY 34, ADD-ON 11, LATER 9

[parse] Documentation parse integrity: 14 checked, 0 violation(s)

summary events: 22 checked, 0 violation(s)
summary ports: 17 checked, 0 violation(s)
summary tables: 71 checked, 0 violation(s)
summary features: 227 checked, 0 violation(s)
summary parse: 14 checked, 0 violation(s)
summary total: 5 checks, 0 violation(s)
audit-docs: clean
```

Exit 0.
