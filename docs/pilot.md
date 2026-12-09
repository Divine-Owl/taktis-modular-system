# Pilot: one scripted business day

Date: 2026-12-10
Scope: Core, Warehouse, Sales, CRM, Chatbot
Environment: Podman, `node:22-bookworm-slim`, `--cpus=4`

`scripts/pilot.ts` builds a fresh database, applies the Core and module
migrations with the project runner, then runs 13 business-day steps in order.
It uses only Node built-ins and exported project functions. No new dependency.

Run:

```
npx tsx scripts/pilot.ts
```

The script creates a temp run directory, sets `FILES_DIR` to
`<run>/files`, and deletes the directory on exit unless `--keep` is passed.
`PILOT_DIR` selects the parent directory for the run directory.

## Steps

| # | Step | Service function | Assertion |
| --- | --- | --- | --- |
| 1 | Onboarding | `getSettings`, `updateSettings`; owner row inserted through `core_users` | Business name is `Pilot Taktis`; exactly one owner user exists. |
| 2 | Product import | `createProduct` for 5 seeds | 5 products with `PILOT-` SKUs and HPP greater than zero. |
| 3 | Opening stock | `ensureDefaultLocation`, `ensureLevels`, `createStockPort().receive` inside `withTx` | Each product `on_hand` equals its opening quantity in `loc-utama`. |
| 4 | Order | `createParty`, `createOrder`, `confirmOrder` | Status `confirmed`, `stock_verified` true, a reservation id, exactly 2 order lines. |
| 5 | Payment | `recordPayment`, `getOrder` | Payment summary is `paid`, paid amount equals the order total, order status is `paid`. |
| 6 | Invoice | `issueInvoice` | Invoice `total_idr` equals the order total and the created order total. |
| 7 | Low-stock alert | `createStockAlertHook`, `postMovement` inside `withTx` | `PILOT-005` drops below `min_stock`, exactly one `stock_low` alert fires, `core_alert_state` has the dedupe row. |
| 8 | Customer import | `importContacts` | 4 CSV rows resolve as `ok,ok,ok,duplicate`; 3 contacts and 3 CRM profiles are created. |
| 9 | Timeline | `customerTimeline` with `createOrderPort` and `createConversationPort` | The customer timeline contains the pilot order entry. |
| 10 | WhatsApp mock | `registerChannel`, `ingestInbound`, `resolveInbound`, `sendReply` | A settings question resolves as `answer`, and one outbound bot message exists. |
| 11 | Handoff | `ingestInbound`, `resolveInbound` | An unmatched question resolves as `handoff`, and the conversation status is `needs_human`. |
| 12 | Backup | `runBackup`, `manifestPathFor` | Backup file exists, is non-empty, and its SHA-256 matches both the result and the manifest. |
| 13 | Restore | `restoreBackup`, `openDatabase` | Restored database reports healthy; `core_parties`, `sales_orders`, and `bot_messages` counts match the source. |

## Approximations

These are the places where a pilot step does not call one packaging function
because the repository does not export one.

- **Step 1, onboarding.** No single setup function seeds a business and its
  first user. The business row is created by `getSettings` and `updateSettings`
  and the owner by `createUser`, which is the exported path and hashes the
  password itself. The business id is the fixed `business` singleton.
- **Step 7, low-stock alert.** Sales has no fulfillment service that both
  consumes stock and passes the warehouse level hook. `consumeInTx` posts the
  movement without the hook. The pilot posts the outbound movement itself with
  `createStockAlertHook` wired, using the pilot order id as the source.
- **Step 10, bot reply.** The WhatsApp webhook route only ingests inbound
  messages. It does not resolve or write a reply. The pilot calls
  `resolveInbound` and then `sendReply` with `senderType: 'bot'` inside the
  24-hour window that `ingestInbound` opened.
- **Transactions.** Async services such as `createOrder`, `confirmOrder`, and
  `resolveInbound` open and close their own `withTx` transactions. `withTx`
  rejects promises, so the pilot cannot wrap an asynchronous step in one outer
  transaction. Each service call is atomic; a step that calls several services
  (order then confirm) is not one transaction. Synchronous writes that need
  grouping (`StockPort.receive`, the low-stock movement) are wrapped in
  `withTx` inside the step.
- **Determinism.** All timestamps are the fixed `2026-12-10T09:00:00.000Z`
  passed through the existing `now` parameters. Rows created by services use
  the platform UUID generator, so their ids vary between runs. Business logic
  and row counts do not.

## Screenshots

This pilot ran headless through services. No browser screenshots were captured.

To repeat it with a browser, run `npm run dev` against the kept database
(`PILOT_DIR` plus `--keep`), then open `/warehouse`, `/sales`, `/crm`, and
`/chatbot`.

## Results

Command, run on 2026-12-10 in Podman on `node:22-bookworm-slim` with `--cpus=4`:

```
podman run --rm --cpus=4 --userns=keep-id -v "$PWD:/app:Z" -w /app \
  -e npm_config_cache=/tmp/npm docker.io/library/node:22-bookworm-slim \
  bash -c 'npx tsx scripts/pilot.ts'
```

Exit 0.

```
PILOT 1 onboarding ok (69 ms)
PILOT 2 product import ok (1 ms)
PILOT 3 opening stock ok (2 ms)
PILOT 4 order ok (5 ms)
PILOT 5 payment ok (1 ms)
PILOT 6 invoice ok (1 ms)
PILOT 7 low-stock alert ok (1 ms)
PILOT 8 customer import ok (2 ms)
PILOT 9 timeline ok (1 ms)
PILOT 10 whatsapp mock ok (4 ms)
PILOT 11 handoff ok (2 ms)
PILOT 12 backup ok (10 ms)
PILOT 13 restore ok (5 ms)
PILOT ALL 13 STEPS ok
{
  "ok": true,
  "database": "/out/taktis-pilot-akINQl/pilot.db",
  "filesDir": "/out/taktis-pilot-akINQl/files",
  "backup": "/out/taktis-pilot-akINQl/backups/taktis-2026-12-10T09-00-00-000Z.db",
  "backupSha256": "cd22df43ffe4b9f1cb2eb85ef6b73981dd3c84a1eb8d757cf91a1b8b0e61ab74",
  "kept": false,
  "steps": [
    {
      "step": 1,
      "name": "onboarding",
      "ms": 69
    },
    {
      "step": 2,
      "name": "product import",
      "ms": 1
    },
    {
      "step": 3,
      "name": "opening stock",
      "ms": 2
    },
    {
      "step": 4,
      "name": "order",
      "ms": 5
    },
    {
      "step": 5,
      "name": "payment",
      "ms": 1
    },
    {
      "step": 6,
      "name": "invoice",
      "ms": 1
    },
    {
      "step": 7,
      "name": "low-stock alert",
      "ms": 1
    },
    {
      "step": 8,
      "name": "customer import",
      "ms": 2
    },
    {
      "step": 9,
      "name": "timeline",
      "ms": 1
    },
    {
      "step": 10,
      "name": "whatsapp mock",
      "ms": 4
    },
    {
      "step": 11,
      "name": "handoff",
      "ms": 2
    },
    {
      "step": 12,
      "name": "backup",
      "ms": 10
    },
    {
      "step": 13,
      "name": "restore",
      "ms": 5
    }
  ],
  "rows": {
    "core_businesses": 1,
    "core_users": 1,
    "core_products": 5,
    "core_parties": 4,
    "wh_stock_levels": 5,
    "wh_stock_movements": 6,
    "wh_reservations": 1,
    "core_alert_state": 2,
    "sales_orders": 1,
    "sales_order_items": 2,
    "sales_payments": 1,
    "sales_invoices": 1,
    "crm_profiles": 3,
    "crm_interactions": 0,
    "bot_conversations": 1,
    "bot_messages": 3,
    "core_audit_logs": 10
  }
}
```

## Findings

1. Step 1 first failed with `OWNER_ID is not defined`, a leftover from a renamed
   binding. It was fixed by assigning the id returned by `createUser`. This is a
   harness defect, not a product defect.
2. `PILOT_DIR` was documented but the code read `FILES_DIR` to pick the parent
   directory, which would have written the pilot run inside the live files
   directory in a container. The code now reads `PILOT_DIR` and overrides
   `FILES_DIR` only inside the run.
3. No product defect surfaced across the 13 steps: onboarding, five products,
   opening stock, order confirm with reservation, payment to paid, invoice total
   equal to order total, one low-stock alert with its dedupe row, CSV import with
   one duplicate, timeline with the order entry, one bot answer, one handoff to
   `needs_human`, backup with a matching checksum, and a restore whose row counts
   match the source.
4. Screenshots are still missing. They need a browser run against a kept
   database, which this headless pilot does not do.
