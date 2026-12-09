# Unified Feature Ownership

Date: 2026-12-09
Purpose: one table, one owner per feature, no overlapping implementation.

## The ownership test

A feature belongs to module X only if all four are true:

1. X owns the table the feature writes.
2. X is the only writer of that table.
3. Any other module reads it through a declared port or receives an event.
4. Removing X does not leave the feature half-implemented elsewhere.

If a feature fails the test, it is either a Core capability or it is split into a producer feature and a consumer feature.

## Phases

| Phase | Meaning |
|---|---|
| P0 | Foundation. Nothing else ships without it |
| P1 | MVP. First sellable deployment, the base release |
| P2 | Add-on. Priced separately and activated after the base install |
| P3 | Later. Not committed; may become an add-on |

The 92 features partition into 72 P0/P1, 11 P2, and 9 P3. The MVP and the base release are the same 72 features. P2 is the add-on pool, P3 is the later pool.

## Unified feature table

92 features. Owner is the only module allowed to write.

### 03 TAKTIS Core (always installed)

| ID | Feature | Owner | Phase | Depends on | Consumed by |
|---|---|---|---|---|---|
| CR-01 | Health and version endpoint: db, migrations, modules, worker, integrations | Core | P0 | - | ops, monitoring |
| CR-02 | Authentication: login, logout, session cookie, password reset | Core | P0 | - | all modules |
| CR-03 | Users, roles, per-module permissions | Core | P0 | CR-02 | all modules |
| CR-04 | Business settings: identity, currency, tax, timezone, receipt header | Core | P0 | - | all modules |
| CR-05 | Module install, license record, ordered migration application | Core | P0 | CR-02, CR-03 | UI shell |
| CR-06 | Product catalog: SKU, unit, category, HPP, sell price, barcode, active flag | Core | P0 | CR-03 | WH, SL, PR, CT |
| CR-07 | Party directory: customers and suppliers, normalized phone, email, address, tags, merge execution and merge log | Core | P0 | CR-03 | SL, CM, CB, WH |
| CR-08 | Audit log writer and viewer | Core | P0 | CR-03 | compliance |
| CR-09 | Outbox and delivery worker with retry and dead-letter state | Core | P0 | CR-01 | all external effects |
| CR-10 | Scheduler: job registration, leases, retries, run history | Core | P0 | CR-09 | CT, CM, WH, SL |
| CR-11 | File storage: volume, metadata, size limits, access control | Core | P0 | CR-03 | CT, PR, SL, CB |
| CR-12 | Integration credentials, connection health, rotation | Core | P1 | CR-03 | CB, SL, CT, CM |
| CR-13 | Messaging transport: WhatsApp in the base, Telegram and email later, templates, delivery status | Core | P1 | CR-09, CR-12 | CB, SL, CM, WH |
| CR-14 | AI gateway: provider key, prompt run, usage log, rate limit | Core | P2 | CR-12 | CB, CT |
| CR-15 | UI shell: nav from installed modules, permission-aware routes, global states | Core | P0 | CR-05 | all modules |
| CR-16 | Dashboard host with one fixed summary card per installed module | Core | P1 | CR-15 | all modules |
| CR-17 | Backup, restore, retention command and schedule | Core | P0 | CR-01 | ops |
| CR-18 | Inbound API keys, rate limit, idempotency store | Core | P1 | CR-03 | n8n, marketplaces |
| CR-19 | Owner alerts through the messaging transport, no in-app inbox | Core | P1 | CR-13 | all modules |
| CR-20 | Full business data export for portability | Core | P2 | CR-03 | client |

### 01 Warehouse and Stock

| ID | Feature | Owner | Phase | Depends on | Consumed by |
|---|---|---|---|---|---|
| WH-01 | Stock level and location per product, default location on install | Warehouse | P1 | CR-06 | SL, PR, CB |
| WH-02 | Stock movement ledger with source reference and idempotency key | Warehouse | P1 | WH-01 | SL, PR, reports |
| WH-03 | Manual adjustment with reason and actor | Warehouse | P1 | WH-02 | audit |
| WH-04 | Stock count by CSV with variance and posting | Warehouse | P1 | WH-02 | owner, reports |
| WH-05 | Low-stock threshold, dedupe, and alert event | Warehouse | P1 | WH-01, CR-10 | Core notifications |
| WH-06 | Reservation: reserve, release, consume; manual release in the base | Warehouse | P1 | WH-01, WH-02 | SL, PR |
| WH-07 | Availability read via StockPort: on hand, reserved, available | Warehouse | P1 | WH-01, WH-06 | SL, PR, CB |
| WH-08 | CSV import of opening stock | Warehouse | P1 | WH-02 | onboarding |
| WH-09 | Supplier stock-in and goods receipt, no PO lifecycle | Warehouse | P1 | CR-07, WH-02 | WH valuation |
| WH-10 | Stock valuation and movement report | Warehouse | P1 | WH-02, CR-06 | owner |
| WH-11 | Barcode scan input, label printing is later | Warehouse | P1 | CR-06 | WH operations |
| WH-12 | Expiry and batch tracking | Warehouse | P3 | WH-02 | F&B vertical |

### 02 Production and Assembly

| ID | Feature | Owner | Phase | Depends on | Consumed by |
|---|---|---|---|---|---|
| PR-01 | Batch creation: product, target qty, due date, assignee | Production | P1 | CR-06 | WH, dashboard |
| PR-02 | BOM per product: components, quantity, scrap percentage | Production | P1 | CR-06 | PR-03 |
| PR-03 | Material reservation on batch start | Production | P1 | PR-02, WH-06 | WH |
| PR-04 | Stage pipeline with transition log | Production | P1 | PR-01 | dashboard |
| PR-05 | Output intake on completion, consume materials | Production | P1 | PR-03, WH-06 | WH |
| PR-06 | Batch material costing at completion | Production | P2 | PR-05, CR-06 | reports |
| PR-07 | Kanban board with stage timestamps | Production | P1 | PR-04 | operations |
| PR-08 | Yield and scrap recording, one actual output quantity | Production | P1 | PR-05 | PR-06 |
| PR-09 | Work instructions and attachments per stage | Production | P3 | CR-11 | operators |
| PR-10 | Production calendar and capacity view | Production | P3 | PR-01 | planning |
| PR-11 | Subcontract and outsource tracking | Production | P3 | PR-01 | planning |

### 04 Sales and Orders

| ID | Feature | Owner | Phase | Depends on | Consumed by |
|---|---|---|---|---|---|
| SL-01 | Order creation: party, items, quantity, price override rules | Sales | P1 | CR-06, CR-07 | CB, CM |
| SL-02 | Order status machine: draft, confirmed, paid, fulfilled, cancelled, returned | Sales | P1 | SL-01 | CB, CM |
| SL-03 | Stock check and reservation on confirmation | Sales | P1 | SL-01, WH-06 | WH |
| SL-04 | HPP and fee snapshot, margin per line and per order | Sales | P1 | SL-01, CR-06 | reports |
| SL-05 | Channel source and channel fee configuration | Sales | P1 | SL-01 | reports |
| SL-06 | Payment records: method, amount, proof, status | Sales | P1 | SL-02, CR-11 | CB |
| SL-07 | Payment gateway charge and webhook reconciliation | Sales | P2 | SL-06, CR-12 | finance |
| SL-08 | Invoice and receipt with sequential numbering | Sales | P1 | SL-02, CR-04 | customer |
| SL-09 | Returns and refunds with stock return | Sales | P2 | SL-02, WH-02 | WH |
| SL-10 | Sales and margin reports by product, channel, period | Sales | P1 | SL-04 | owner |
| SL-11 | Marketplace order ingestion from Shopee and TikTok | Sales | P2 | CR-18, SL-01 | operations |
| SL-12 | Order status and history read via OrderPort | Sales | P1 | SL-02 | CB, CM |
| SL-13 | Quotations and conversion to order | Sales | P3 | SL-01 | sales |
| SL-14 | Shipment and tracking number | Sales | P1 | SL-02 | CB |

### 05 Content Automation

| ID | Feature | Owner | Phase | Depends on | Consumed by |
|---|---|---|---|---|---|
| CT-01 | Campaign with objective and period | Content | P1 | CR-03 | CT-02 |
| CT-02 | Post with caption, media, platform, scheduled time | Content | P1 | CT-01, CR-11 | CT-03 |
| CT-03 | Content calendar view | Content | P1 | CT-02 | operations |
| CT-04 | Approval workflow: draft, review, approved | Content | P1 | CT-02 | owner |
| CT-05 | Publish to Instagram, TikTok, Telegram through Core adapters | Content | P2 | CT-02, CR-12 | audience |
| CT-06 | Publish retry and failure reason | Content | P2 | CT-05, CR-09 | operations |
| CT-07 | Asset library with tags | Content | P1 | CR-11 | CT-02 |
| CT-08 | AI caption drafting with mandatory human approval | Content | P2 | CR-14 | CT-02 |
| CT-09 | Post performance metrics ingestion | Content | P3 | CT-05, CR-12 | reports |
| CT-10 | Duplicate an existing post, with hashtag sets | Content | P1 | CT-02 | operations |
| CT-11 | Bulk scheduling and duplication | Content | P3 | CT-02 | operations |
| CT-12 | UTM and link tagging for attribution handoff | Content | P3 | CT-02 | SL |

### 06 CRM and Database

| ID | Feature | Owner | Phase | Depends on | Consumed by |
|---|---|---|---|---|---|
| CM-01 | Customer profile extension: stage, tags, notes, source | CRM | P1 | CR-07 | CM-04 |
| CM-02 | Interaction log with source module reference | CRM | P1 | CR-07 | CM-07 |
| CM-03 | Duplicate detection and merge request by normalized phone; Core executes the merge | CRM | P1 | CR-07 | CM-01 |
| CM-04 | Pipeline stages and manual stage moves | CRM | P1 | CM-01 | owner |
| CM-05 | Follow-up tasks and reminders | CRM | P1 | CM-01, CR-10 | owner |
| CM-06 | Fixed filter presets: stage, last order, tag, spend | CRM | P1 | CM-01, SL-12 | CM-10 |
| CM-07 | Customer timeline: orders, conversations, interactions | CRM | P1 | CM-02, SL-12, CB-02 | owner |
| CM-08 | Total spend and order count, computed on demand | CRM | P1 | SL-12 | CM-06 |
| CM-09 | Contact import from CSV | CRM | P1 | CR-07 | onboarding |
| CM-10 | Segmented broadcast with template and opt-out | CRM | P2 | CM-06, CR-13 | customers |
| CM-11 | Do-not-contact flag per party | CRM | P1 | CR-07 | CM-10, CB |

### 07 Chatbot and Service

| ID | Feature | Owner | Phase | Depends on | Consumed by |
|---|---|---|---|---|---|
| CB-01 | WhatsApp channel connection and inbound webhook verification | Chatbot | P1 | CR-12, CR-18 | CB-02 |
| CB-02 | Conversation threads with status: bot, needs human, resolved | Chatbot | P1 | CB-01 | CM-07 |
| CB-03 | Message storage and agent reply within the service window | Chatbot | P1 | CB-02, CR-13 | customer |
| CB-04 | FAQ knowledge base with intent matching | Chatbot | P1 | CR-03 | CB-05 |
| CB-05 | Answers from business data via OrderPort, StockPort, settings | Chatbot | P1 | CB-04, SL-12, WH-07 | customer |
| CB-06 | Human handoff with assignment and SLA timer | Chatbot | P1 | CB-02, CR-19 | agent |
| CB-07 | Canned replies | Chatbot | P1 | CB-02 | agent |
| CB-08 | Unknown-question capture as FAQ candidates | Chatbot | P1 | CB-04 | owner |
| CB-09 | LLM answer mode with retrieval and confidence fallback | Chatbot | P2 | CB-05, CR-14 | customer |
| CB-10 | Telegram, web widget, Instagram DM channels | Chatbot | P3 | CB-02 | customer |
| CB-11 | Bot analytics: counts on the inbox header | Chatbot | P1 | CB-02 | owner |
| CB-12 | Rate limiting and abuse handling | Chatbot | P1 | CB-01, CR-18 | operations |

## Shared capabilities and their owner

These are not features of a business module. They are kernel capabilities with one owner and many consumers.

| Capability | Owner | Consumers | Rule |
|---|---|---|---|
| Product identity and price | Core | WH, SL, PR, CT | Modules store `product_id` and snapshots, never the master name or price |
| Party identity | Core | SL, CM, CB, WH | Modules store `party_id`, never a copied phone or name as the join key |
| Party merge | Core | SL, CM, CB, WH | Core executes the merge; each module repoints its own rows through `PartyMergePort` |
| Stock locations | Warehouse | WH, SL, PR, CB | One default location in the base; modules read it through `LocationPort`, pass `location_id`, and never store location names |
| Money and rounding | Core | all | One formatter, one tax rate, integer IDR |
| Permissions | Core | all | Modules declare permission keys, Core enforces |
| Scheduling | Core | CT, CM, WH, SL | Modules register jobs, Core runs them |
| Messaging transport | Core | CB, SL, CM, WH | Modules compose content, Core sends and records delivery |
| AI execution | Core | CB, CT | Modules own prompts and features, Core owns keys and usage |
| File storage | Core | CT, PR, SL, CB | Modules own associations, Core owns bytes and access |
| Audit | Core | all | Modules call the audit port, never write their own log |
| Outbox | Core | all | Only Core delivers external effects |
| Dashboard card | Core | all | Modules compute their own summary numbers |
| Global search | Core | all | Modules register a search provider, Core renders results |

## Collision resolutions

The features most likely to be built twice, and the decision.

| Tempting feature | Wrong owner | Correct owner | Why |
|---|---|---|---|
| Product name, price, HPP editing | Warehouse | Core | Sales, production, and content reference the same product |
| Customer name, phone, email editing | CRM | Core | Chatbot and sales must resolve the same party |
| Lifetime value calculation | Sales | CRM | CRM computes spend on demand from `OrderPort`; events are refresh signals only |
| Stock quantity on the product form | Core | Warehouse | Core owns identity, warehouse owns quantity |
| Order status endpoint for chatbot | Chatbot | Sales via `OrderPort` | One state machine, one writer |
| WhatsApp sending code | Chatbot | Core transport | Sales and CRM also send; credentials belong in one place |
| Message template storage | Chatbot | Core transport | Templates are a channel concern, shared by senders |
| FAQ answers inside content posts | Content | Chatbot | Content is public posts, chatbot is answer retrieval |
| Campaigns to customers | Content | CRM | Content is public publishing, CRM is direct segmented messaging |
| Payment gateway client | Sales | Core adapter, Sales state | Credentials in Core, payment state machine in Sales |
| Invoice numbering | Sales | Core numbering service | Sequence must be unique and auditable across documents |
| Notification text and triggers | Core | Module | Core transports, module decides when and what |
| Low-stock alert computation | Core | Warehouse | Warehouse owns the threshold and the ledger |
| Dashboard KPI computation | Core | Module card | Core renders one card, module supplies the numbers |
| Cross-module report | Any module | Owning modules, rendered by Core | Core must not become a second analytics store |
| Customer tags | CRM | Core party tags | Shared labels must be visible to sales and chatbot |
| Customer segments | Core | CRM | Segments are saved queries over relationship state |
| Supplier records | Warehouse | Core party, type supplier | Party identity is shared |
| Supplier stock-in | Core | Warehouse | Goods receipt changes stock, stock is warehouse. The full PO lifecycle is a later add-on |
| Cash and expense ledger | Sales | Future Finance module | Margin is not cash; do not fake accounting in Sales |
| Shipping carrier API | Sales | Core adapter, Sales records | Credentials and transport are kernel concerns |
| File upload endpoint per module | Each module | Core storage | One upload path, one quota, one access rule |
| Search across modules | Each module | Core shell with module providers | One search box in the shell |

## Verification of this document

- 92 feature rows, unique IDs, one owner each.
- Every feature lists its dependencies, and every dependency resolves to a feature ID in this table.
- No feature row names two owners.
- Every cross-module dependency appears in `docs/02-integrations.md` as a port or an event.
