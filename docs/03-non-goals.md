# Non-Goals: What Not To Implement, and Where It Belongs

Date: 2026-12-09
Purpose: stop the same feature from being built twice under two names.

## The rule

Every feature has one owner. If a module needs data it does not own, it reads through a port or reacts to an event. It does not store a copy as master data, and it does not build a second version of the feature.

## 1. Unified anti-overlap table

| Module | Do not implement | Belongs to | Why | Enforcement |
|---|---|---|---|---|
| 01 Warehouse | Product master editing: name, price, HPP, category, barcode | Core | Four modules reference the same product | Warehouse stores `product_id` only; product form exists only in Core |
| 01 Warehouse | Customer or supplier profile editing | Core | Party identity is shared with sales, CRM, chatbot | Warehouse uses `PartyPort` |
| 01 Warehouse | Order creation, checkout, discounts | Sales | Stock does not know commercial terms | No sales tables imported |
| 01 Warehouse | Margin, revenue, or profit reports | Sales | Warehouse has quantity and cost, not price paid | Valuation report only, no revenue columns |
| 01 Warehouse | WhatsApp or email sending | Core transport | Credentials and retry belong in one place | Warehouse emits `warehouse.stock.low`, Core notifies |
| 01 Warehouse | Production stage tracking | Production | Different aggregate, different lifecycle | Warehouse only receives stock movements |
| 01 Warehouse | Cash, expense, or accounting ledger | Future Finance module | Quantity is not money | No ledger tables in warehouse |
| 01 Warehouse | Customer-facing chatbot answers | Chatbot | Warehouse exposes availability, chatbot composes answers | `StockPort` read only |
| 02 Production | Product catalog or price editing | Core | Shared master data | `CatalogPort` |
| 02 Production | Stock level ownership | Warehouse | Production consumes stock, does not hold it | `StockPort` |
| 02 Production | Selling finished goods | Sales | Sales owns orders and payment | Production emits `production.batch.completed` |
| 02 Production | Supplier purchase and goods receipt | Warehouse | Receipt changes stock | Production reserves and consumes only |
| 02 Production | Customer records or communication | Core plus CRM | No customer concept in manufacturing | No party writes |
| 02 Production | Content or marketing of output | Content | Publishing is a different workflow | None |
| 02 Production | Payroll or labor costing | Future Finance module | Out of scope for MVP | Costing is material only |
| 03 Core | Stock quantities, reservations, or movements | Warehouse | Core owns identity, warehouse owns quantity | No stock tables in Core |
| 03 Core | Order state machine, margin, payment state | Sales | Core is not a commerce engine | No order tables in Core |
| 03 Core | Conversation storage, FAQ matching, handoff | Chatbot | Core only transports messages | `core_messages` is transport metadata, not a transcript |
| 03 Core | Customer pipeline, segments, LTV | CRM | Core owns identity, CRM owns relationship | No stage or LTV columns in `core_parties` |
| 03 Core | Content calendar, posts, publishing | Content | Core only stores assets and credentials | No post tables in Core |
| 03 Core | Production BOM or batch state | Production | Core has no manufacturing concept | None |
| 03 Core | Module KPI computation | Owning module | Core would become a second analytics store | Widgets call module providers |
| 03 Core | Workflow builder or visual automation | n8n, external | Clients already use n8n | Core emits webhooks only |
| 04 Sales | Stock quantity or stock ledger | Warehouse | Stock changes belong to one writer | `StockPort` |
| 04 Sales | Product master or HPP editing | Core | Price and cost are shared master data | Snapshot only, read from `CatalogPort` |
| 04 Sales | Customer profile, tags, segments, LTV | CRM | Sales records the order, CRM owns the relationship | `party_id` plus order snapshot |
| 04 Sales | Chat threads or FAQ answers | Chatbot | Sales sends notifications, chatbot holds conversations | `MessagingPort` for one-off sends |
| 04 Sales | Content publishing or campaign planning | Content | Different audience and workflow | None |
| 04 Sales | Production scheduling or BOM | Production | Sales orders do not schedule the factory | `OrderPort` exposes status only |
| 04 Sales | General ledger, cash book, expenses, tax filing | Future Finance module | Margin is not accounting | Tax rate comes from Core settings |
| 04 Sales | Marketplace API client code | Core adapter | Credentials and signing are kernel concerns | Sales receives normalized orders |
| 04 Sales | Courier API client code | Core adapter | Transport is a kernel concern | Sales stores tracking numbers only |
| 04 Sales | Location names or per-location stock reads | Warehouse | One location master | Sales stores `location_id`, reads through `StockPort` |
| 05 Content | Customer records, consent, opt-out | CRM plus Core | Public publishing is not direct marketing | Content has no party writes |
| 05 Content | Revenue, orders, or margin attribution math | Sales | Content supplies UTM tags, Sales computes revenue | `content.post.published` plus UTM handoff |
| 05 Content | Direct WhatsApp broadcast to segments | CRM | Segmented direct messaging is a CRM feature | Content publishes to public channels |
| 05 Content | FAQ answers or customer service replies | Chatbot | Different surface, different lifecycle | None |
| 05 Content | Product master or price editing | Core | Shared master data | `CatalogPort` read only |
| 05 Content | AI model keys or provider management | Core AI gateway | Keys and usage belong in one place | `AiPort` |
| 05 Content | Social inbox or comment moderation | Chatbot, later | Not in scope | None |
| 06 CRM | Party identity: name, phone, email, address | Core | Duplicate identity breaks sales and chatbot | `PartyPort`, profile extension only |
| 06 CRM | Executing a party merge or rewriting another module's `party_id` rows | Core | A half-merged party breaks sales and chatbot; one orchestrator must hold the transaction | `crm_merge_candidates` records a request; Core runs the merge |
| 06 CRM | Order creation, status, payment | Sales | CRM observes, it does not sell | `OrderPort` read only |
| 06 CRM | Message storage or conversation threads | Chatbot | Transcripts belong to the conversation owner | `ConversationPort` returns links only |
| 06 CRM | Campaign publishing to social platforms | Content | Public publishing is Content | CRM only sends direct messages |
| 06 CRM | Stock or production data | Warehouse, Production | No operational role | None |
| 06 CRM | Accounting, invoicing, cash | Sales plus future Finance | CRM has no money movement | LTV is a read model |
| 06 CRM | User accounts or permissions | Core | Auth is kernel | None |
| 07 Chatbot | Product catalog or stock quantity | Core, Warehouse | Chatbot answers questions, does not own data | `CatalogPort`, `StockPort` |
| 07 Chatbot | Order state or payment state | Sales | One state machine | `OrderPort` |
| 07 Chatbot | Customer profile, stage, or LTV | CRM plus Core | Chatbot resolves identity, CRM owns relationship | `PartyPort`, no profile writes |
| 07 Chatbot | WhatsApp, Telegram, or email transport code | Core transport | Shared credentials and retries | `MessagingPort` |
| 07 Chatbot | Content posts or publishing schedule | Content | Different surface | None |
| 07 Chatbot | AI model provisioning and key management | Core AI gateway | One key store, one usage log | `AiPort` |
| 07 Chatbot | Human agent ticketing with SLAs across channels | Later, dedicated service desk | Out of scope for MVP | Handoff only |

## 2. Tempting duplicates and the resolution

| Feature seen twice | Version A | Version B | Resolution |
|---|---|---|---|
| Product record | `wh_products` in Warehouse | product fields in Sales lines | Core owns one product, Warehouse owns quantity, Sales snapshots price and HPP |
| Customer record | `crm_customers` | phone string in Sales event | Core owns party, CRM owns profile, Sales stores `party_id` |
| Low stock alert | Warehouse threshold | Core dashboard warning | Warehouse computes and emits, Core only transports and displays |
| WhatsApp send | Chatbot reply | Sales order notification | Core transport, two callers, one credential and one retry path |
| Message template | Chatbot FAQ answer | CRM broadcast copy | Core stores channel templates, modules supply variables |
| Content campaign | Content post campaign | CRM broadcast to segment | Content equals public posts, CRM equals direct messages |
| Scheduling | Content publish time | CRM reminder, stock digest | Core scheduler, three job definitions |
| Dashboard number | Core summary cards | Module report pages | Module computes, Core renders the slot |
| File upload | Per-module upload endpoint | Core storage | Core storage only |
| Audit trail | Module activity table | Core audit log | Core audit only, CRM interaction is a separate customer-facing concept |
| Search | Per-module search box | Global search | Core shell plus module search providers |
| CSV import | Per-module importer | Core generic importer | Module owns its format, Core provides storage and job runner |
| Tags | CRM tags | Core party tags | Core party tags, CRM segments are saved queries |
| Notifications | Module sends its own alerts | Core owner alerts over transport | Core only |
| Numbering | Sales invoice counter | Warehouse PO counter | Core numbering service, one sequence per document type |
| AI calls | Chatbot prompt code | Content caption code | Core gateway, module owns prompt and feature |
| Payment state | Sales status | Chatbot "already paid" answer | Sales owns state, chatbot reads through `OrderPort` |

## 3. System-wide anti-goals

| Do not build | Reason |
|---|---|
| Microservices or a message broker | Ops cost per client exceeds the price point |
| Dynamic plugin runtime | Fragile in Next.js, security risk, unpredictable migrations |
| Multi-tenant row scoping | Contradicts self-hosted and data ownership |
| Visual workflow builder | Clients already run n8n; competing with it is wasted work |
| Business intelligence warehouse | Reports stay in the owning module |
| Custom accounting or tax filing | A future Finance module, not a side effect of Sales |
| AI model training or fine-tuning | Use provider models through the gateway |
| Mobile apps in the first release | Responsive web is enough for the target client |
| Public marketplace of third-party modules | Only TAKTIS-authored modules, licensed per install |
| Real-time collaboration or websockets | Not required by any P1 feature |
| Offline-first sync | Not required, and it conflicts with single-writer SQLite |

## 4. Boundary tests

These are executable acceptance checks for the boundaries. They should exist as integration tests once implementation starts.

| Test | Setup | Expected |
|---|---|---|
| Sales without Warehouse | Install Core plus Sales only | Order confirms with `stock_verified=false`, no crash, no missing table error |
| Chatbot without Sales | Install Core plus Chatbot only | "Where is my order" answers that lookup is unavailable, no error |
| Chatbot without Warehouse | Install Core plus Chatbot plus Sales | Stock questions answer unavailable, order questions work |
| Production without Warehouse | Install Core plus Production only | Install is blocked by manifest `requires`, with a clear message |
| CRM without Sales | Install Core plus CRM only | CRM works, timeline shows no orders, no crash |
| Double confirmation | Confirm the same order twice | Stock deducted once, second call returns the stored result |
| Duplicate webhook | Send the same provider event twice | One order created, second returns the stored response |
| Cross-module write attempt | Code review: Warehouse imports sales schema | Lint rule fails the build |
| Uninstall CRM | Soft uninstall | Sales, Warehouse, Chatbot unaffected |
| Content reading revenue | Content tries to compute margin | Not possible, no sales tables imported, must call Sales report API |
| Party merge with Sales absent | Install Core plus CRM, merge two parties | Merge completes, CRM rows repoint, no attempt to call a missing `PartyMergePort` |
| Party merge with Sales present | Install Core plus Sales plus CRM, merge two parties | Both modules repoint in one transaction, a failure rolls back the whole merge |
| Event handler writes a business record | Code review: handler inserts a `crm_interactions` row from an event | Rejected; the row is derived from a port or written by the producing transaction |

## 5. Review checklist

Before merging any feature, answer all five:

1. Which feature ID does this implement, and is it in `docs/01-feature-ownership.md`?
2. Does this write a table owned by another module? If yes, stop.
3. Does this import another module's schema or service file? If yes, stop.
4. Does this call an external provider directly? If yes, move it behind a Core adapter.
5. Does this duplicate a row from section 2? If yes, name the resolution and follow it.
