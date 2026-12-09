# Scope Truncation for an Affordable Modular Product

Date: 2026-12-09
Purpose: decide what to remove, defer, or simplify so the product can be sold cheaply without gutting what each module is for.

## 1. The rule

Cut only what the module's purpose does not require. A feature can go if a client can still achieve the module's reason for existing using a manual step, a simpler screen, or an existing tool they already use.

The purpose test, per module:

| Module | Core purpose, in one sentence | Floor that must survive |
|---|---|---|
| Core | Make modules installable, secure, and interoperable | auth, migrations, catalog, parties, shell, backup |
| Warehouse | Know exactly what stock you have and where it went | stock in, stock out, adjustment, ledger |
| Production | Know what is being made, at which stage, and what it consumed | batch, BOM, material out, output in |
| Sales | Know what you sold, to whom, and what you actually earned | order, HPP snapshot, margin, payment status |
| Content | Keep public posting consistent and on schedule | calendar, post, approval, publish or remind |
| CRM | Know who your customers are and what happened with them | identity, interaction log, pipeline, follow-up |
| Chatbot | Answer repeat questions and hand off the rest | channel, FAQ, answer, handoff |

If a proposed cut breaks the floor, it is not a truncation, it is a different product.

## 2. Five tests before cutting anything

| Test | Question | If yes |
|---|---|---|
| Core purpose | Does the client still get the one-sentence purpose without it? | safe to cut |
| External approval | Does it need Meta app review, marketplace approval, or a payment provider account? | defer, because calendar time is outside your control |
| State machine | Does it add a new lifecycle with transitions and history? | simplify the lifecycle before cutting the feature |
| Integration | Does it add a third-party API, credentials, retries, and breakage support? | defer, this is the most expensive kind of feature |
| Manual bridge | Can a staff member do it in under two minutes outside the app? | cut or defer, and document the manual step |

Priority order for reduction, highest payoff first:

1. External integrations (approval, credentials, support, breakage).
2. Secondary state machines (returns, purchase orders, quotations, approvals beyond one).
3. Analytics and reporting depth (charts, RFM, metrics ingestion).
4. UI polish (drag boards, calendar widgets, label printing).
5. Edge cases (multi-location, expiry, subcontract, extra channels).

Do it in that order. Cutting UI polish while keeping three external integrations saves little and keeps the support burden.

## 3. Highest-impact truncations

Effort bands: S is under a day, M is one to three days, L is four days or more, for one experienced developer. These are estimates, not commitments. L to M means the simplification reduces the original L-band work to M.

These twelve decisions remove the most work and the most ongoing support.

| ID | Feature | Decision | Why the module still works | Effort |
|---|---|---|---|---|
| SL-07 | Payment gateway charge and reconciliation | Add-on | Manual transfer plus proof upload is how most UMKM already take payment | L |
| SL-11 | Shopee and TikTok order ingestion | Add-on | Orders are entered manually or imported by CSV, which is one screen | L |
| CT-05 | Auto-publish to Instagram, TikTok, Telegram | Add-on | The module still plans, approves, and reminds. Staff copies the caption | L |
| CM-10 | Segmented broadcast | Add-on | CRM still records customers, stages, tasks, and history | L |
| CB-09 | LLM answer mode | Add-on | Keyword FAQ plus human handoff already answers repeat questions | L |
| CR-14 | AI gateway | Add-on with CB-09 | Nothing else needs it once AI is optional | L |
| SL-09 | Returns and refunds | Add-on | Cancelled orders plus a manual stock adjustment cover the common case | L |
| WH-09 | Purchase order lifecycle | Simplify to stock-in form | Stock still increases with a supplier and a reference number | L to M |
| CB-10 | Telegram, web widget, Instagram DM | Later add-on | WhatsApp is where the customers are | L |
| PR-10 | Production calendar and capacity | Later add-on | Batch due dates already show load | L |
| PR-11 | Subcontract tracking | Later add-on | Not a first-year need for the target client | L |
| CT-09 | Post performance metrics | Later add-on | Platform analytics already exist and are better | L |

Twelve features start at L-band. Eleven leave the MVP as priced add-ons; one of those, WH-09, stays in the base reduced to a stock-in form. Nine more are later add-ons, not built in this release.

## 4. Per-module truncations

### 4.1 Core (03)

| ID | Feature | Decision | Change | Core purpose still met because | Effort |
|---|---|---|---|---|---|
| CR-02 | Authentication | Simplify | No email password reset. Owner resets via CLI or admin screen | Login, sessions, and lockout remain | S |
| CR-03 | Users and permissions | Simplify | Two fixed roles, owner and staff, with a fixed permission map. No custom roles | Access control remains | M |
| CR-05 | Module install | Simplify | CLI install applies migrations. Signed license file checked at boot, no installer UI, no license server | Modules can still be installed, sold, and activated later | M |
| CR-06 | Product catalog | Simplify | Drop unit conversions. One base unit per product | Catalog still powers every module | S |
| CR-07 | Party directory | Simplify | One free-text address, tags as a text column, no join table | Identity and search remain | S |
| CR-08 | Audit log | Simplify | Append-only entries with filter. No before/after diff | Disputes can still be traced | S |
| CR-09 | Outbox | Simplify | CLI replay and dead-letter inspection, no admin UI | Delivery still survives restarts | S |
| CR-11 | File storage | Simplify | Local volume only, no signed URLs, permission checked per request | Uploads still work | S |
| CR-12 | Integration credentials | Simplify | Only the providers actually sold, configured in one screen | Credentials still centralized | M |
| CR-13 | Messaging transport | Simplify | WhatsApp only in MVP. Email and Telegram deferred | The channels clients use remain | M |
| CR-16 | Dashboard | Simplify | Fixed summary cards per installed module, no widget registry | One screen still shows the business | M |
| CR-17 | Backup | Simplify | One documented command plus cron, no UI, no retention automation | Data can still be saved and restored | S |
| CR-18 | Inbound API keys | Simplify | One key per install, module scope checked by path | n8n can still call the API | S |
| CR-19 | Owner alerts | Simplify | Owner WhatsApp alerts only, no in-app inbox | Alerts still arrive | M |
| CR-14 | AI gateway | Add-on | Paid add-on with CB-09 | Not needed by any base feature | L |
| CR-20 | Full data export | Add-on | SQLite file copy plus per-module CSV in MVP | Portability promise is still honest | M |

### 4.2 Warehouse (01)

| ID | Feature | Decision | Change | Core purpose still met because | Effort |
|---|---|---|---|---|---|
| WH-04 | Stock opname | Simplify | Import counted quantities by CSV, show variance, post. No session workflow or approvals | Stock still gets corrected with a record | M |
| WH-06 | Reservation | Simplify | Manual release only, no expiry job | Overselling is still prevented | S |
| WH-09 | Supplier stock-in | Simplify | Stock-in form with supplier, reference number, and lines. No PO lifecycle, no partial receipt | Inbound stock and supplier history remain | L to M |
| WH-10 | Valuation report | Simplify | One table with quantity, HPP, value, CSV export. No charts | Owner still sees inventory value | S |
| WH-11 | Barcode labels | Simplify | Scan input stays, label printing removed | Fast entry still works with existing labels | S |
| WH-12 | Expiry tracking | Later add-on | Not in this release | Standard stock still works for non-perishable clients | M |

### 4.3 Production (02)

| ID | Feature | Decision | Change | Core purpose still met because | Effort |
|---|---|---|---|---|---|
| PR-02 | BOM | Simplify | One active BOM per product, no versions | Material planning still works | S |
| PR-07 | Kanban board | Simplify | List grouped by stage with stage buttons, no drag | Work still moves through stages | M |
| PR-08 | Yield and scrap | Simplify | One actual output quantity field, no variance analytics | Completion still records reality | S |
| PR-06 | Batch costing | Add-on | Not in MVP | Margin already comes from Sales | M |
| PR-09 | Stage attachments | Later add-on | Not in MVP | Notes cover instructions | M |
| PR-10 | Production calendar | Later add-on | Not in MVP | Due dates show load | L |
| PR-11 | Subcontract | Later add-on | Not in MVP | In-house production is the target | L |

### 4.4 Sales (04)

| ID | Feature | Decision | Change | Core purpose still met because | Effort |
|---|---|---|---|---|---|
| SL-02 | Order status | Simplify | draft, confirmed, paid, fulfilled, cancelled. No returned state | The sale lifecycle remains | S |
| SL-08 | Invoice | Simplify | Print CSS only, no PDF service | Receipts still print | S |
| SL-10 | Reports | Simplify | One sales list with totals and CSV, no charts | Revenue and margin are visible | M |
| SL-14 | Shipments | Simplify | One tracking number field, no courier API | Customers still get tracking | S |
| SL-07 | Payment gateway | Add-on | Manual transfer and proof in MVP | Payment status is still recorded | L |
| SL-09 | Returns | Add-on | Cancel plus manual stock adjustment in MVP | Stock and money still reconcile | L |
| SL-11 | Marketplace ingestion | Add-on | Manual entry or CSV import | Orders still enter the system | L |
| SL-13 | Quotations | Later add-on | Not in MVP | Direct orders cover the target client | M |

### 4.5 Content (05)

| ID | Feature | Decision | Change | Core purpose still met because | Effort |
|---|---|---|---|---|---|
| CT-10 | Templates | Simplify | Duplicate an existing post, no template library | Reuse still possible | S |
| CT-05 | Auto-publish | Add-on | Copy-ready caption plus reminder. No provider publishing | Posting still happens on schedule | L |
| CT-06 | Publish retry | Add-on | With auto-publish | Nothing to retry without it | S |
| CT-08 | AI caption | Add-on | With the AI gateway | Staff write captions | M |
| CT-09 | Post metrics | Later add-on | Not in MVP | Platform analytics are better | L |
| CT-11 | Bulk scheduling | Later add-on | Not in MVP | One post at a time is enough | M |
| CT-12 | UTM tagging | Later add-on | Not in MVP | No attribution claim without Sales integration | S |

### 4.6 CRM (06)

| ID | Feature | Decision | Change | Core purpose still met because | Effort |
|---|---|---|---|---|---|
| CM-03 | Dedupe and merge | Simplify | Duplicate warning plus a manual merge request; Core executes the merge, no automatic engine | One customer still has one record | M |
| CM-06 | Segments | Simplify | Fixed filters: stage, last order, tag, spend. No saved rule engine | Staff can still find a group | M |
| CM-08 | LTV and RFM | Simplify | Total spend and order count, no RFM or nightly recompute | Value is still visible | S |
| CM-11 | Consent | Simplify | One do-not-contact flag per party | Contact preferences still honored | S |
| CM-10 | Broadcast | Add-on | Paid add-on | CRM still tracks and reminds | L |

### 4.7 Chatbot (07)

| ID | Feature | Decision | Change | Core purpose still met because | Effort |
|---|---|---|---|---|---|
| CB-05 | Business-data answers | Simplify | Order status and business hours only in MVP, stock answer optional | The most asked questions are covered | S |
| CB-06 | Handoff | Simplify | Unassigned queue plus owner alert, no SLA timer | A human still takes over | M |
| CB-11 | Analytics | Simplify | Counts on the inbox header, no analytics screen | The owner sees volume and handoff rate | S |
| CB-09 | LLM answers | Add-on | Paid add-on | FAQ plus handoff still answers repeat questions | L |
| CB-10 | Extra channels | Later add-on | WhatsApp only in this release | The target customer is on WhatsApp | L |

## 5. Do not cut

These look optional and are not. Removing them breaks the product promise or creates support debt that costs more than the feature.

| Feature | Why it stays |
|---|---|
| Migrations and module install, CR-05 | Without them a module cannot be sold or upgraded |
| Authentication, CR-02, CR-03 | A self-hosted system with no login is a liability |
| Stock movement ledger, WH-02 | The whole warehouse promise is traceability |
| Idempotency on stock and orders, WH-02, SL-03 | Double deduction is the fastest way to lose a client |
| HPP and price snapshot, SL-04 | Margin history must not change retroactively |
| Manual payment with proof, SL-06 | This is the default payment path, not a fallback |
| Invoice numbering, SL-08 | Disputes and tax need stable numbers |
| WhatsApp 24-hour window rule, CB-03 | Violating it gets the client's number restricted |
| Backup and restore, CR-17 | Self-hosted data loss is unrecoverable reputation damage |
| Minimal audit log, CR-08 | Disputes and mistakes need a trail |
| CSV import, WH-08, CM-09 | Onboarding without import is unusable for an existing shop |
| Core catalog and party, CR-06, CR-07 | Without them modules cannot be compatible |

## 6. Resulting MVP scope

Kept means shipped as is. Simplified means shipped with reduced scope. Add-on means priced and available separately. Later means not built in this release, still sellable as a later add-on.

| Module | Keep | Simplify | Add-on | Later | MVP features |
|---|---|---|---|---|---|
| Core | 4 | 14 | 2 | 0 | 18 of 20 |
| Warehouse | 6 | 5 | 0 | 1 | 11 of 12 |
| Production | 4 | 3 | 1 | 3 | 7 of 11 |
| Sales | 6 | 4 | 3 | 1 | 10 of 14 |
| Content | 5 | 1 | 3 | 3 | 6 of 12 |
| CRM | 6 | 4 | 1 | 0 | 10 of 11 |
| Chatbot | 7 | 3 | 1 | 1 | 10 of 12 |
| **Total** | **38** | **34** | **11** | **9** | **72 of 92** |

The MVP ships 72 features, of which 34 are reduced in scope. Eleven become priced add-ons in the current release. Nine are later add-ons: designed, priced when built, not committed to a date.

## 7. What this does to price and support

| Cost driver | Before truncation | After truncation |
|---|---|---|
| Provider approvals | Meta app review, marketplace partner approval, payment provider onboarding | WhatsApp only, which is still work but single |
| Credentials per client | 5 to 8 provider keys | 1 to 2 |
| Failure modes to support | webhook signatures, token refresh, rate limits, reconciliation for each provider | WhatsApp delivery plus manual payment |
| State machines | order, payment, return, purchase order, production, content publish | order, production, content approval |
| Reporting surface | charts, RFM, metrics ingestion, valuation | tables, totals, CSV |
| Install effort | provider setup and verification per client | domain, WhatsApp, stock import |

The affordable base price is defensible because the base product is one integration deep, not six. The add-ons carry their own setup fee and monthly support, which is also where the recurring revenue lives.

## 8. Commercial packaging

| Tier | Contents |
|---|---|
| Base module | Kept and simplified features. Installs from a package, one WhatsApp channel, manual payments, CSV import, one stock location |
| Available add-on | Payment gateway (SL-07), marketplace sync (SL-11), returns (SL-09), auto-publish (CT-05, CT-06), AI caption (CT-08), AI gateway (CR-14), LLM chatbot (CB-09), broadcast (CM-10), batch costing (PR-06), full data export (CR-20) |
| Later add-on | Expiry tracking (WH-12), the full purchase order lifecycle behind WH-09, stage attachments (PR-09), production calendar (PR-10), subcontract (PR-11), quotations (SL-13), post metrics (CT-09), bulk scheduling (CT-11), UTM tagging (CT-12), extra channels (CB-10), extra stock locations |
| Care plan | Backup monitoring, updates, WhatsApp template maintenance, integration health |

Two lists, not one, and the difference is honest: an available add-on has a migration path and a support cost known today. A later add-on is a thing the product can sell when a client asks, not a promise on a date. Every add-on ships through the add-on activation flow in ADR-010, so its tables exist before the feature is switched on.

Sell the base at the low price. Price each add-on by the support it creates, not by the code it contains. The gateway and marketplace add-ons are expensive to support because every provider change breaks them.

## 8.1 Verdict glossary

| Verdict | Meaning |
|---|---|
| KEEP | Ships as specified. |
| SIMPLIFY | Ships as a narrower build: fewer fields, fewer states, or fewer integrations than the full spec. The workflow still runs end to end, and nothing is half-built. The exact reduction is written in the appendix note for each feature. |
| ADD-ON | Priced separately, not in the base. Has a migration path, ships when sold. |
| LATER | Not built in this release. Sellable later as an add-on; no date promised. |

`LATER` replaced the old `CUT`. Nothing in the 92-feature list is marked never sold; the difference between `ADD-ON` and `LATER` is commitment and readiness, not permission to sell. The deck uses the same two names on slide 09.

## 9. Verification

- Every feature ID in this document exists in `docs/01-feature-ownership.md`.
- The full classification covers all 92 features exactly once.
- Keep plus simplify equals the MVP count per module.
- The counts in section 6 match the appendix.

## Appendix: full classification

### Core

| ID | Feature | Verdict |
|---|---|---|
| CR-01 | Health endpoint | KEEP |
| CR-02 | Authentication | SIMPLIFY |
| CR-03 | Users and permissions | SIMPLIFY |
| CR-04 | Business settings | KEEP |
| CR-05 | Module install | SIMPLIFY |
| CR-06 | Product catalog | SIMPLIFY |
| CR-07 | Party directory | SIMPLIFY |
| CR-08 | Audit log | SIMPLIFY |
| CR-09 | Outbox | SIMPLIFY |
| CR-10 | Scheduler | KEEP |
| CR-11 | File storage | SIMPLIFY |
| CR-12 | Integration credentials | SIMPLIFY |
| CR-13 | Messaging transport | SIMPLIFY |
| CR-14 | AI gateway | ADD-ON |
| CR-15 | UI shell | KEEP |
| CR-16 | Dashboard | SIMPLIFY |
| CR-17 | Backup | SIMPLIFY |
| CR-18 | Inbound API keys | SIMPLIFY |
| CR-19 | Notification center | SIMPLIFY |
| CR-20 | Data export | ADD-ON |

### Warehouse

| ID | Feature | Verdict |
|---|---|---|
| WH-01 | Stock level | KEEP |
| WH-02 | Movement ledger | KEEP |
| WH-03 | Manual adjustment | KEEP |
| WH-04 | Stock opname | SIMPLIFY |
| WH-05 | Low-stock alert | KEEP |
| WH-06 | Reservation | SIMPLIFY |
| WH-07 | Availability read | KEEP |
| WH-08 | CSV import | KEEP |
| WH-09 | Supplier stock-in | SIMPLIFY |
| WH-10 | Valuation report | SIMPLIFY |
| WH-11 | Barcode labels | SIMPLIFY |
| WH-12 | Expiry tracking | LATER |

### Production

| ID | Feature | Verdict |
|---|---|---|
| PR-01 | Batch creation | KEEP |
| PR-02 | BOM | SIMPLIFY |
| PR-03 | Material reservation | KEEP |
| PR-04 | Stage pipeline | KEEP |
| PR-05 | Output intake | KEEP |
| PR-06 | Batch costing | ADD-ON |
| PR-07 | Kanban board | SIMPLIFY |
| PR-08 | Yield and scrap | SIMPLIFY |
| PR-09 | Stage attachments | LATER |
| PR-10 | Production calendar | LATER |
| PR-11 | Subcontract | LATER |

### Sales

| ID | Feature | Verdict |
|---|---|---|
| SL-01 | Order creation | KEEP |
| SL-02 | Order status | SIMPLIFY |
| SL-03 | Stock check and reservation | KEEP |
| SL-04 | HPP and margin snapshot | KEEP |
| SL-05 | Channel and fee | KEEP |
| SL-06 | Payment records | KEEP |
| SL-07 | Payment gateway | ADD-ON |
| SL-08 | Invoice | SIMPLIFY |
| SL-09 | Returns | ADD-ON |
| SL-10 | Reports | SIMPLIFY |
| SL-11 | Marketplace ingestion | ADD-ON |
| SL-12 | Order read port | KEEP |
| SL-13 | Quotations | LATER |
| SL-14 | Shipments | SIMPLIFY |

### Content

| ID | Feature | Verdict |
|---|---|---|
| CT-01 | Campaign | KEEP |
| CT-02 | Post | KEEP |
| CT-03 | Calendar | KEEP |
| CT-04 | Approval | KEEP |
| CT-05 | Auto-publish | ADD-ON |
| CT-06 | Publish retry | ADD-ON |
| CT-07 | Asset library | KEEP |
| CT-08 | AI caption | ADD-ON |
| CT-09 | Post metrics | LATER |
| CT-10 | Templates | SIMPLIFY |
| CT-11 | Bulk scheduling | LATER |
| CT-12 | UTM tagging | LATER |

### CRM

| ID | Feature | Verdict |
|---|---|---|
| CM-01 | Profile extension | KEEP |
| CM-02 | Interaction log | KEEP |
| CM-03 | Dedupe and merge | SIMPLIFY |
| CM-04 | Pipeline | KEEP |
| CM-05 | Tasks and reminders | KEEP |
| CM-06 | Segments | SIMPLIFY |
| CM-07 | Timeline | KEEP |
| CM-08 | LTV and RFM | SIMPLIFY |
| CM-09 | Contact import | KEEP |
| CM-10 | Broadcast | ADD-ON |
| CM-11 | Consent | SIMPLIFY |

### Chatbot

| ID | Feature | Verdict |
|---|---|---|
| CB-01 | WhatsApp channel | KEEP |
| CB-02 | Conversation threads | KEEP |
| CB-03 | Message and reply | KEEP |
| CB-04 | FAQ knowledge base | KEEP |
| CB-05 | Business-data answers | SIMPLIFY |
| CB-06 | Handoff | SIMPLIFY |
| CB-07 | Canned replies | KEEP |
| CB-08 | Unknown capture | KEEP |
| CB-09 | LLM answers | ADD-ON |
| CB-10 | Extra channels | LATER |
| CB-11 | Analytics | SIMPLIFY |
| CB-12 | Abuse handling | KEEP |
