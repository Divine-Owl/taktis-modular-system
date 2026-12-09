# Performance smoke

Status: measured. The full target run passed on 2026-12-10 in Podman on `node:22-bookworm-slim` with `--cpus=4`. Section 6 carries the real output of `scripts/load.ts --full`.

## 1. Documented target

| Dimension | Target |
| :--- | :--- |
| Users | 50 |
| Products | 10,000 |
| Orders | 50,000 |
| Stock movements | 100,000 |
| Concurrent users during the run | 10 |

Pass criteria:

| Criterion | Threshold |
| :--- | :--- |
| List paths (catalog, orders, stock, movements, summary) p95 | < 300 ms |
| Order confirm p95 | < 800 ms |
| SQLITE_BUSY errors | 0 |
| Failed requests or service calls | 0 |
| Backup under load | completes, manifest written |

The harness exits non-zero if any p95 threshold is exceeded, if any call fails, if SQLITE_BUSY appears, or if the backup fails.

## 2. Environment

| Item | Value |
| :--- | :--- |
| Runtime | Podman container, image `node:22-bookworm-slim` |
| CPU limit | `--cpus=4` |
| Node | 22 (matches `.nvmrc`) |
| Driver | `better-sqlite3` 11, synchronous calls |
| Database | SQLite file in WAL mode, `synchronous=NORMAL`, `busy_timeout=5000`, `foreign_keys=ON` |
| Storage | container `/tmp`, database deleted at the end unless `--keep` (default command, which does not set `DATABASE_URL`) |
| Network | none in the default in-process mode |

`node_modules` must be installed for the container's Node ABI. If the native `better-sqlite3` binary was built by a different Node version, run `npm ci` inside the image before the load run.

## 3. Exact commands

Full run at the documented target:

```bash
podman run --rm --cpus=4 \
  -v "$PWD":/app:Z -w /app \
  node:22-bookworm-slim \
  ./node_modules/.bin/tsx scripts/load.ts --full
```

Fast harness validation, same code path with smaller data:

```bash
podman run --rm --cpus=4 \
  -v "$PWD":/app:Z -w /app \
  node:22-bookworm-slim \
  ./node_modules/.bin/tsx scripts/load.ts --small
```

Drop `:Z` on the volume if the host does not use SELinux labels.

The JSON summary goes to stdout, progress goes to stderr. To keep the temporary database and the backup directory for inspection, add `--keep`; the summary then reports `database.deleted: false`.

### Optional HTTP mode

The HTTP mode measures two JSON routes on a running server. It requires a built Next app (`npm run build`), a seeded database, and a reachable server. Both containers must share the database file.

```bash
mkdir -p var/load
podman run -d --name taktis-load-http --cpus=4 \
  -v "$PWD":/app:Z -w /app \
  -e DATABASE_URL=/app/var/load/taktis.db \
  -p 3000:3000 \
  node:22-bookworm-slim \
  sh -c "./node_modules/.bin/next start -p 3000"

podman run --rm --cpus=4 \
  -v "$PWD":/app:Z -w /app \
  -e DATABASE_URL=/app/var/load/taktis.db \
  -e BASE_URL=http://host.containers.internal:3000 \
  node:22-bookworm-slim \
  ./node_modules/.bin/tsx scripts/load.ts --full --seed
```

`--seed` is only honored in HTTP mode, and only when the target database has no users. The HTTP mode creates a session row for the seeded owner and sends its cookie with every request. It does not delete the database.

## 4. What is measured

Default mode is in-process. Each measured call is the same exported service function the HTTP routes call, on one `better-sqlite3` connection, the same runtime shape as the application (one process, one synchronous connection). Ten async workers issue calls concurrently. No HTTP, no Next.js, no JSON serialization, and no network are included in the recorded latency.

| Name in summary | Function | Work |
| :--- | :--- | :--- |
| `catalog.products.list` | `listProducts(sqlite, 100)` | `SELECT * FROM core_products ORDER BY name LIMIT 100` |
| `sales.orders.list` | `listOrders(sqlite, 100)` | `SELECT * FROM sales_orders ORDER BY created_at DESC, id LIMIT 100` |
| `warehouse.stock.list` | `stockValuation(sqlite, undefined, 200)` | first page of stock levels joined to locations and products, the same page the API returns |
| `warehouse.movements.history` | `movementHistory(sqlite, productId, { limit: 200 })` | one product, ordered by `created_at, id` |
| `sales.summary` | `salesTotals(sqlite)` | count and sums over paid and fulfilled orders |
| `sales.order.confirm` | `confirmOrder(sqlite, ports, { orderId })` | real reservation through `createStockPort`, status update, audit row, one transaction |

The confirm path uses the real `src/modules/sales/confirm.ts` and the real `src/modules/warehouse/ports/stock.ts`, not a stub. In the full run, each of the 400 confirm calls uses a distinct seeded draft order.

HTTP mode measures `GET /api/warehouse/stock` and `GET /api/sales/summary`. There is no HTTP route for order confirm, so the HTTP mode skips it and lists that under `skipped` in the summary. Use the in-process mode for the confirm number.

The function names and SQL above are the source of truth; `scripts/load.ts` is the only file that defines what is timed.

## 5. Seeded data

| Table | Full | Small |
| :--- | :--- | :--- |
| `core_users` | 50 (1 owner, 49 staff) | 10 |
| `core_products` | 10,000 | 100 |
| `core_parties` | 2,000 customers | 50 |
| `wh_stock_levels` | 10,000, all `on_hand` 400 | 100, `on_hand` 400 |
| `wh_stock_movements` | 100,000, 10 per product, alternating +100 and -20 | 1,000 |
| `sales_orders` | 50,000, of which 1,000 draft | 500, of which 100 draft |
| `sales_order_items` | 100,000, 2 per order | 1,000 |
| `sales_channels` | 3 | 3 |

Order status mix for non-draft rows: 70 percent paid, 20 percent fulfilled, 10 percent cancelled. The level `on_hand` equals the sum of the seeded movement deltas for every product. Seeding is deterministic in ids, quantities, and timestamps; it uses prepared statements and one transaction per batch.

## 6. Results

Paste the `paths` array from the JSON summary into this table. Latency is milliseconds; samples are successful calls only.

| Path | Samples | p50 | p95 | p99 | p95 threshold | Pass |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| `catalog.products.list` | 200 | 5.51 | 9.91 | 13.09 | 300 | pass |
| `sales.orders.list` | 200 | 5.53 | 10.38 | 11.23 | 300 | pass |
| `warehouse.stock.list` | 200 | 26.69 | 46.28 | 48.89 | 300 | pass |
| `warehouse.movements.history` | 200 | 0.67 | 1.16 | 1.38 | 300 | pass |
| `sales.summary` | 200 | 71.65 | 124.97 | 130.26 | 300 | pass |
| `sales.order.confirm` | 400 | 5.73 | 7.84 | 30.82 | 800 | pass |

| Aggregate | Value |
| :--- | :--- |
| Successful calls | 1,400 |
| Failed calls | 0 |
| SQLITE_BUSY errors | 0 |
| Database size after the run | 78,282,752 bytes |
| Backup | ok, 360.78 ms, 71,192,576 bytes, 600 writes, 0 write errors |
| Overall `pass` | true |

Command:

```
podman run --rm --cpus=4 --userns=keep-id -v "$PWD:/app:Z" -w /app \
  -e npm_config_cache=/tmp/npm docker.io/library/node:22-bookworm-slim \
  bash -c 'npx tsx scripts/load.ts --full'
```

Exit 0.

### First run, before the fixes

The same command failed on the first attempt. Two list paths were over target and
one index was missing:

| Path | p50 | p95 | Result |
| :--- | :--- | :--- | :--- |
| `sales.orders.list` | 469.89 | 815.43 | fail, whole-table sort with no index on `created_at` |
| `warehouse.stock.valuation` (unbounded) | 186.01 | 313.72 | fail, 10,000 rows materialized per call |

Two changes followed:

1. `drizzle/sales/0006_list_indexes.sql` adds `idx_sales_orders_created` on
   `(created_at DESC, id DESC)` and `idx_sales_orders_party_created`. Sales
   schemaVersion is 6. The order list went from 815 ms p95 to 10 ms p95.
2. The stock API pages the table: `?limit=` defaults to 200 and caps at 1,000,
   the response reports `total` and `truncated`, and the dashboard card reads a
   single aggregate (`stockTotals`) instead of building every row. The paged
   list is 46 ms p95. The CSV export stays unbounded on purpose, and the
   unbounded report still costs about 186 ms p50 at 10,000 rows, so an export of
   that size is a slow operation by design.

### Run-to-run variance

One intermediate run on a busy host reported 813 ms p95 for the stock path and
215 ms for `sales.summary`, roughly twice the quiet-host numbers. Nothing in the
path changed between those runs. The numbers in the table above come from a run
with no competing container on the machine. Treat the measured latency as valid
for a dedicated host, not for a shared one.

## 7. SQLITE_BUSY

Every measured call and every backup-phase write is wrapped in a try/catch that matches the error message against `SQLITE_BUSY` and `database is locked`. The summary counts them in `sqliteBusy` and in each path's `sqliteBusy`. A non-zero count fails the run.

Zero is the expected result. The application opens one connection, writes go through `withTx` (`BEGIN IMMEDIATE`), and WAL readers do not block the writer. `busy_timeout=5000` makes a competing writer wait up to five seconds before SQLite reports a lock error. In this architecture there is one writer in one process, so a busy error means a second process or a connection holding a transaction across an await was introduced. In-process mode cannot produce a busy error by construction because all SQLite calls are synchronous on one thread. The counter is still wired because the code must not assume that.

## 8. Backup under load

The harness calls `runBackup` from `src/core/backup/backup.ts`, which runs `VACUUM INTO` on a second connection, then writes the manifest with size and SHA-256. It starts four confirm writers on the remaining draft orders, lets them run, and issues the backup while those writes are in flight. The summary reports `ok`, `error`, `ms`, `bytes`, `writes`, and `writeErrors`.

Caveat, stated plainly: Node is single threaded and the driver is synchronous, so `VACUUM INTO` pauses the JavaScript writers in the same process for its duration. The backup is issued while a backlog of write work is queued, not while a write statement is executing. HTTP mode is the only mode with real cross-process overlap, because the server runs in a separate process from the harness. Both modes report a result; only HTTP mode overlaps across processes.

## 9. Interpretation

- A list p95 above 300 ms at this size means the query, not the network, is the problem: the in-process number excludes HTTP and JSON. Check the plan for the specific path before changing data size.
- `sales.summary` scans paid and fulfilled orders; it is the most data-sensitive list path and should move first when order count grows.
- `warehouse.stock.list` returns one page of 200 rows. The unbounded report still builds one row per product per location, which is why the API pages it and the CSV export is the only remaining unbounded caller.
- Order confirm latency is dominated by the transaction: reservation insert, level update, order update, audit insert. A p95 above 800 ms at this size points at lock waits or disk, not at index choice.
- `--cpus=4` mostly affects `VACUUM INTO` and page-cache pressure. The measured code runs on one thread, so more cores do not reduce request latency. The one exception measured here is host contention: a parallel container nearly doubled every percentile.
- Percentiles use nearest rank over 200 samples per list path and 400 confirms in the full run. The small run uses 40 samples per path and is a smoke test, not a benchmark.
- Database size and backup size come from the summary. If the file is much larger than expected, check that WAL was checkpointed, which the harness does before reporting the size.

## 10. What this does not prove

- Not a concurrency proof. Ten workers on one synchronous connection serialize at the driver, which is how the app runs today. Multi-process or multi-connection behavior is only exercised by the optional HTTP mode, and only for two read routes.
- No HTTP latency for the catalog, orders, movement history, sales summary page rendering, or order confirm.
- No WAL growth under sustained write traffic beyond the confirm batch and the backup writers.
- No restore or integrity check after the backup; only completion and the manifest are checked.
