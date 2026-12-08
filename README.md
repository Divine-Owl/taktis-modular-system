# TAKTIS Modular System

Self-hosted, client-VPS-ready operational suite for Indonesian UMKM and solopreneurs. Built as a **Modular Monolith** so clients can start with **01 Warehouse & Stock** on Day 1 and enable **04 Sales & Orders** or **06 CRM** later via `.env` without changing servers or migrating away from their data.

## Architecture
- **03 TAKTIS Core (`src/core/`)**: Auth, RBAC, `ModuleRegistry`, typed `EventBus`, and Drizzle ORM (`SQLite WAL` default for 1GB–2GB VPS, or `PostgreSQL`).
- **01 Warehouse & Stock (`src/modules/warehouse/`)**: `wh_products`, `wh_stock_movements` ledger, low-stock threshold alerts.
- **04 Sales & Orders (`src/modules/sales/`)**: `sales_orders`, channel fee & HPP margin snapshots, emits `sales.order.completed` to deduct stock automatically.

## Client VPS Quick Start (Docker)
1. Copy `.env.example` to `.env` and set `TAKTIS_MODULES`, `APP_DOMAIN`, and `SESSION_SECRET`:
   ```bash
   cp .env.example .env
   ```
2. Start the system:
   ```bash
   docker compose up -d --build
   ```

## Enabling Additional Modules
Update `TAKTIS_MODULES` in `.env` (e.g. `TAKTIS_MODULES=warehouse,sales`) and restart:
```bash
docker compose up -d
```
