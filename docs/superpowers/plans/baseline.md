# Baseline audit

Package P0.1. Audit of the recovery commit, recorded 2026-12-09 before any
change to the product was made.

## Identity

| Field | Value |
|---|---|
| Remote | `github.com/Divine-Owl/taktis-modular-system` |
| Visibility | private |
| Branch | `main` |
| Commit | `c2f2fc1397bc1c60725449d0c67239c8ca443f3e` |
| Commit date | 2026-12-09 03:48:32 +0700 |
| Commit subject | `fix: ensure scanner modal cancel button calls closeScannerModal` |
| Tracked files | 46 |
| Disk usage | 88 KB |
| TypeScript files | 37 |
| TypeScript lines | 1,566 |

The README claims 1,597 TypeScript lines. The measured count is 1,566, off by 31.

## Toolchain

| Field | Value |
|---|---|
| Image | `docker.io/library/node:22-bookworm-slim` |
| Runtime | Node 22.23.5 |
| CPU limit | `--cpus=4`, `cpu.max` = `400000 100000` |
| Next.js | 15.5.29 |

Node 26.13.1 cannot install the baseline. `better-sqlite3@11.10.0` has no
prebuilt binary for that ABI and its source build fails inside
`deps/sqlite3/src/util/data.lzz`. Node 22 uses a prebuilt binary and installs in
about one second. This is why the repo pins `.nvmrc` to 22 and why constraint 2
forbids developing on Node 26.

## Commands at `c2f2fc1`

| Command | Exit | Result |
|---|---|---|
| `npm install --no-audit --no-fund` | 0 | 130 packages |
| `npx tsc --noEmit` | **2** | one error |
| `npx next build` | **1** | same error, after a successful compile |

`tsc` output, complete:

```
src/modules/sales/service.ts(57,50): error TS2345: Argument of type '{ orderId: string; channel: string; items: { sku: string; qty: number; }[]; actorUserId: string; }' is not assignable to parameter of type '{ orderId: string; channel: string; customerEmail?: string | undefined; customerName?: string | undefined; grossTotal: number; items: { sku: string; qty: number; }[]; actorUserId: string; }'.
  Property 'grossTotal' is missing in type '{ orderId: string; channel: string; items: { sku: string; qty: number; }[]; actorUserId: string; }' but required in type '{ orderId: string; channel: string; customerEmail?: string | undefined; customerName?: string | undefined; grossTotal: number; items: { sku: string; qty: number; }[]; actorUserId: string; }'.
```

`next build` output, tail:

```
   ▲ Next.js 15.5.29
   Creating an optimized production build ...
 ✓ Compiled successfully in 6.0s
   Linting and checking validity of types ...
Failed to compile.

./src/modules/sales/service.ts:57:50
Type error: Argument of type '{ orderId: string; channel: string; items: { sku: string; qty: number; }[]; actorUserId: string; }' is not assignable to parameter of type '{ orderId: string; channel: string; customerEmail?: string | undefined; customerName?: string | undefined; grossTotal: number; items: { sku: string; qty: number; }[]; actorUserId: string; }'.
Next.js build worker exited with code: 1 and signal: null
```

## The error is two errors

The missing `grossTotal` is a one-line typing fix. The event name is not:
`sales.order.completed` appears in six places and is **not** in the frozen event
catalog. The catalog defines `sales.order.created`, `sales.order.confirmed`,
`sales.order.paid`, `sales.order.fulfilled`, and `sales.order.cancelled`. The
name `completed` was deliberately removed during the spec reconciliation.

So the baseline does not merely omit work. It disagrees with the spec on an
interface that modules subscribe to.

## Schema inventory at `c2f2fc1`

17 tables, 0 migrations, 0 tests, no lockfile.

| File | Tables |
|---|---|
| `src/core/db/schema.core.ts` | `core_businesses`, `core_users`, `core_audit_logs`, `core_webhooks` |
| `src/modules/warehouse/schema.ts` | `wh_products`, `wh_stock_movements` |
| `src/modules/production/schema.ts` | `prod_batches`, `prod_stage_logs` |
| `src/modules/sales/schema.ts` | `sales_orders`, `sales_order_items` |
| `src/modules/content/schema.ts` | `cnt_campaigns`, `cnt_posts` |
| `src/modules/crm/schema.ts` | `crm_customers`, `crm_interactions` |
| `src/modules/chatbot/schema.ts` | `bot_faqs`, `bot_conversations`, `bot_messages` |

Absent: locations, reservations, parties, license, sessions, outbox,
idempotency keys, stock ledger.

## Divergences from the spec

| Spec requires | Baseline has |
|---|---|
| UUIDv4 text primary keys | `prd_${Date.now()}`, `ord_${Date.now()}` |
| ISO-8601 UTC text timestamps | integer epoch seconds, `mode: 'timestamp'` |
| `wh_products.stock` derived from a ledger | mutable `stock` column |
| Parties owned by Core | customers owned by CRM as `crm_customers` |
| Ports with `tx: Tx` and `PortResult<T>` | services call the `db` singleton directly |
| Zod at every boundary | no `zod` |
| Post-commit handlers never write business records | `src/modules/warehouse/events.ts` deducts stock inside a `sales.order.*` handler |
| Locale rendered from business settings | not present |

## Interpretation

Roughly 18 percent of the target schema exists, and the party model conflicts
with the spec rather than extending it. The UI shell, the module registry, and
the page routes are worth keeping. The data layer is replacement work, not
extension work.

Because of that, the 67 package-day estimate in the plan is optimistic. P1 was
priced as kernel extension. It is mostly kernel construction.

## Post-audit state

Commit `97d9271` fixes only the compile error: `grossTotal` is passed and
`sales.order.completed` is renamed to `sales.order.confirmed` across the emitter,
the event map, the webhook dispatcher, CRM, and Warehouse. Nothing else changed.

Verified after the fix, again in Podman with `--cpus=4`:

| Command | Exit |
|---|---|
| `npm install --no-audit --no-fund` | 0 |
| `npx tsc --noEmit` | 0 |
| `npx next build` | 0 |

`next build` route table, complete:

```
Route (app)                                 Size  First Load JS
┌ ƒ /                                     1.1 kB         109 kB
├ ○ /_not-found                            991 B         104 kB
├ ƒ /api/health                            123 B         103 kB
├ ƒ /chatbot                             1.11 kB         109 kB
├ ƒ /content                             1.11 kB         109 kB
├ ƒ /crm                                 1.11 kB         109 kB
├ ƒ /production                          1.11 kB         109 kB
├ ƒ /sales                               1.11 kB         109 kB
└ ƒ /warehouse                           1.11 kB         109 kB
+ First Load JS shared by all             103 kB
```

The Warehouse handler that deducts stock inside an event handler is still there.
It compiles now and it violates constraint 10. It is P2.5 and P3.1's job to
remove it, not P0.1's.
