# Modularity Hardening Implementation Plan (#6)

**Goal:** Unify module registries into a single source of truth, enforce `404` / `notFound()` guards on disabled module pages and APIs, and provide safe null-port fallbacks for `StockPort` and `LocationPort`.

**Architecture:** One enabled-module resolver in `src/core/modules/registry.ts` backed by `src/core/manifest/registry.generated.ts` and license state, driving dynamic sidebar nav, dashboard widgets, `requireModule(moduleId)` guards, and null-adapter bindings in `src/core/ports/null-adapters.ts`.

**Tech Stack:** Next.js App Router, TypeScript, Node built-in test runner (`node --test` via `npm run verify`).

**Spec:** `docs/superpowers/specs/2026-12-14--backend-completion-design.md` (Section 5.1)

**Global Constraints:**
- Booting with `TAKTIS_MODULES=chatbot,sales` must expose only `chatbot` and `sales` in nav/dashboard and return `404` on `/warehouse`, `/production`, `/crm`, `/content` (pages and APIs).
- `Sales` (`confirm.ts`, `returns.ts`) and `Chatbot` (`answers.ts`) must complete flows without errors when `warehouse` is disabled.

**Review Focus:**
- Disabled module page routes return Next.js `notFound()` (404), not 500 or empty shells.
- Disabled module API routes (`/api/<module>/*` and `/api/v1/<module>/*`) return JSON `404` before touching module tables.
- Null `StockPort` returns `available: null` and `reserve` marks `unverified` (`stock_verified: false`).
- Null `LocationPort` returns safe non-throwing defaults on `default()` and `list()`.

---

### Task 1: Unify Module Registry & Dynamic Nav/Widget Derivation
- **Modify:** `src/core/modules/registry.ts`, `src/core/settings/nav.ts`, `src/core/install/install.ts`
- **Test:** `tests/core/registry.test.ts` (Create)
- **Interfaces:**
  - Consumes: `src/core/manifest/registry.generated.ts`, `TAKTIS_MODULES`, license state
  - Produces: `getEnabledModules()`, `isModuleEnabled(id)`, `getEnabledNavItems()`, `getEnabledWidgets()`

1. **Write failing test** in `tests/core/registry.test.ts` asserting that setting `TAKTIS_MODULES=chatbot,sales` returns only `['chatbot', 'sales']` from `getEnabledModules()` and `getEnabledNavItems()` contains no `warehouse`, `production`, `crm`, or `content` entries.
2. **Run test to verify it fails:** `node --import tsx --test tests/core/registry.test.ts` (expected: missing exports or hardcoded `MODULE_NAV` leakage).
3. **Implement minimal code:** Consolidate `src/core/modules/registry.ts` to derive active modules from `registry.generated.ts` + `TAKTIS_MODULES` + license check, and update `src/core/settings/nav.ts` and `src/core/install/install.ts` to read from `getEnabledModules()`.
4. **Run test to verify it passes:** `node --import tsx --test tests/core/registry.test.ts` (expected: pass).
5. **Commit:** `git add src/core/modules/registry.ts src/core/settings/nav.ts src/core/install/install.ts tests/core/registry.test.ts && git commit -m "refactor(core): unify module registry and derive nav dynamically"`

### Task 2: Add `requireModule(moduleId)` Guard for Pages and API Routes
- **Create:** `src/core/modules/guard.ts`
- **Modify:** `src/app/(app)/<module>/**/page.tsx`, `src/app/api/<module>/**/route.ts`, `src/app/api/v1/<module>/**/route.ts`
- **Test:** `tests/core/module-guard.test.ts` (Create)
- **Interfaces:**
  - Consumes: `isModuleEnabled(moduleId)` from `src/core/modules/registry.ts`
  - Produces: `requireModulePage(moduleId)` (calls `notFound()`), `requireModuleApi(moduleId)` (returns `NextResponse.json({ error: 'Module not enabled' }, { status: 404 }) | null`)

1. **Write failing test** in `tests/core/module-guard.test.ts` asserting `requireModuleApi('warehouse')` returns HTTP `404` when `TAKTIS_MODULES=chatbot,sales` and `null` when `warehouse` is enabled, and `requireModulePage('warehouse')` throws Next.js `NEXT_NOT_FOUND` when disabled.
2. **Run test to verify it fails:** `node --import tsx --test tests/core/module-guard.test.ts` (expected: module not found).
3. **Implement minimal code:** Create `src/core/modules/guard.ts` and wire `requireModulePage` / `requireModuleApi` into all `(app)/<module>` pages and `/api/<module>` + `/api/v1/<module>` route handlers.
4. **Run test to verify it passes:** `node --import tsx --test tests/core/module-guard.test.ts` (expected: pass).
5. **Commit:** `git add src/core/modules/guard.ts src/app tests/core/module-guard.test.ts && git commit -m "feat(core): enforce requireModule 404 guards on disabled pages and APIs"`

### Task 3: Harden `StockPort` and `LocationPort` Null Adapters
- **Modify:** `src/core/ports/null-adapters.ts`, `src/modules/sales/confirm.ts`, `src/modules/sales/returns.ts`, `src/modules/chatbot/answers.ts`
- **Test:** `tests/core/null-ports.test.ts` (Create)
- **Interfaces:**
  - Consumes: `StockPort` (`src/core/ports/stock.ts`), `LocationPort` (`src/core/ports/location.ts`)
  - Produces: `createNullAdapters()` returning safe `StockPort` (`available: null`, `reserve` -> `unverified`) and `LocationPort` (`default()` / `list()` safe defaults)

1. **Write failing test** in `tests/core/null-ports.test.ts` running a `sales` order confirm + return and a `chatbot` stock query with `createNullAdapters()` (`warehouse` disabled), asserting no throws and `stock_verified === false` on confirmed orders.
2. **Run test to verify it fails:** `node --import tsx --test tests/core/null-ports.test.ts` (expected: fail on missing/throwing null adapter behavior).
3. **Implement minimal code:** Update `src/core/ports/null-adapters.ts` for `StockPort` and `LocationPort` and ensure `sales` and `chatbot` handle `available: null` / `unverified` gracefully.
4. **Run test to verify it passes:** `node --import tsx --test tests/core/null-ports.test.ts && npm run verify` (expected: pass).
5. **Commit:** `git add src/core/ports/null-adapters.ts src/modules/sales src/modules/chatbot tests/core/null-ports.test.ts && git commit -m "feat(ports): harden null StockPort and LocationPort for standalone modules"`
