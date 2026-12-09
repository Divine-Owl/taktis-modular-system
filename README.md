# TAKTIS Modular System

Self-hosted, client-VPS-ready operational suite for Indonesian UMKM and solopreneurs. Built as a **Modular Monolith** covering all **7 TAKTIS modules** from the Notion system architecture, so clients can enable only what they need today via `.env` and turn on more modules later without changing servers or migrating databases.

## All 7 TAKTIS Modules
| # | Module | Key (`TAKTIS_MODULES`) | Tables | Role |
| :--- | :--- | :--- | :--- | :--- |
| **01** | **Warehouse & Stock** | `warehouse` | `wh_products`, `wh_stock_movements` | SKUs, stock ledger, low-stock alerts |
| **02** | **Production Tracking** | `production` | `prod_batches`, `prod_stage_logs` | Work orders, stage tracking, finished-goods output |
| **03** | **Web, API & TAKTIS Core** | *(always on)* | `core_businesses`, `core_users`, `core_audit_logs`, `core_webhooks` | Auth, RBAC, `ModuleRegistry`, `EventBus`, n8n/WA webhook dispatcher |
| **04** | **Sales & Orders** | `sales` | `sales_orders`, `sales_order_items` | Multi-channel orders, HPP & fee margin snapshots |
| **05** | **Content Automation** | `content` | `cnt_campaigns`, `cnt_posts` | Content calendar, status pipeline, publish triggers |
| **06** | **CRM & Database** | `crm` | `crm_customers`, `crm_interactions` | Leads, customer LTV, auto-updated from orders |
| **07** | **AI Chatbot & Service** | `chatbot` | `bot_faqs`, `bot_conversations`, `bot_messages` | FAQ knowledge base, support threads, human handoff |

## Client VPS Quick Start (Docker)
1. Copy `.env.example` to `.env` and set `TAKTIS_MODULES`, `APP_DOMAIN`, and `SESSION_SECRET`:
   ```bash
   cp .env.example .env
   ```
2. Start the system:
   ```bash
   docker compose up -d --build
   ```

## Backup and restore
`npm run backup` runs `VACUUM INTO` and writes `backups/taktis-<timestamp>.db` plus a `.manifest.json` with the size and SHA-256 of the database and every stored file. A failure alerts the owner through the notification port and exits non-zero.

```bash
npm run restore -- backups/taktis-2026-12-10T00-00-00-000Z.db /fresh/path/taktis.db
```

Restore refuses an existing target, checks the manifest checksum, and opens the copy to report health before you swap it in.

## Enabling Additional Modules
Update `TAKTIS_MODULES` in `.env` (for example, `TAKTIS_MODULES=warehouse,production,sales,content,crm,chatbot`) and restart:
```bash
docker compose up -d
```
