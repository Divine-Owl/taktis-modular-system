# License `installId` Binding Implementation Plan (#2)

**Goal:** Bind signed license files to a single deployment using a persistent `installId` (`core_meta` + `/data/install-id`), while keeping existing 0.1.0 licenses without `installId` valid.

**Architecture:** Generate `crypto.randomUUID()` on first boot into `core_meta` (`key = 'install_id'`) and mirror to `/data/install-id`. Validate optional `claims.installId` in `verifyLicense`, returning `reason: 'install_mismatch'` on mismatch, gating add-on surfaces to `404`, and reporting `install_mismatch` in `/api/health` without leaking the ID.

**Tech Stack:** TypeScript, Node `crypto`, SQLite (`better-sqlite3`), Node built-in test runner.

**Spec:** `docs/superpowers/specs/2026-12-14--backend-completion-design.md` (Section 5.3)

**Global Constraints:**
- Licenses without `installId` must remain valid.
- `/api/health` must report `install_mismatch` without exposing the `installId` string.
- Not hardware-fingerprinted; survives DB backup/restore.

**Review Focus:**
- Matching `installId` passes verification.
- Mismatched `installId` fails with `reason: 'install_mismatch'`, returns `404` on add-on routes, keeps base modules working, and does not leak `installId` in `/api/health`.
- Absent `installId` passes verification for backward compatibility.

---

### Task 1: `core_meta` Migration, `installId` Bootstrap & CLI Script
- **Create:** `drizzle/core/0009_core_meta.sql`, `src/core/license/install-id.ts`, `scripts/install-id.ts`
- **Modify:** `src/core/db/schema/core.ts`
- **Test:** `tests/core/install-id.test.ts` (Create)
- **Interfaces:**
  - Produces: `getOrCreateInstallId(sqlite, dataDir)` returning UUID string and mirroring to `<dataDir>/install-id`; `scripts/install-id.ts` CLI

1. **Write failing test** in `tests/core/install-id.test.ts` asserting `getOrCreateInstallId` creates a UUID in `core_meta` (`install_id`), writes `<dataDir>/install-id`, and returns the exact same UUID on subsequent calls.
2. **Run test to verify it fails:** `node --import tsx --test tests/core/install-id.test.ts` (expected: missing table/module).
3. **Implement minimal code:** Create `drizzle/core/0009_core_meta.sql`, `src/core/license/install-id.ts`, and `scripts/install-id.ts`.
4. **Run test to verify it passes:** `node --import tsx --test tests/core/install-id.test.ts` (expected: pass).
5. **Commit:** `git add drizzle/core/0009_core_meta.sql src/core/db/schema/core.ts src/core/license/install-id.ts scripts/install-id.ts tests/core/install-id.test.ts && git commit -m "feat(license): persist installId in core_meta and /data/install-id"`

### Task 2: Enforce `installId` in `verifyLicense`, `scripts/license-issue.ts` & `/api/health`
- **Modify:** `src/core/license/license.ts`, `scripts/license-issue.ts`, `src/app/api/health/route.ts`, `docs/licenses/README.md`
- **Test:** `tests/core/license.test.ts`, `tests/core/health.test.ts`
- **Interfaces:**
  - Consumes: `getOrCreateInstallId`
  - Produces: `LicenseClaims.installId?: string`, `verifyLicense(..., { installId })` returning `reason: 'install_mismatch'` on mismatch

1. **Write failing tests** in `tests/core/license.test.ts` and `tests/core/health.test.ts` covering:
   - Matching `installId` -> `valid: true`
   - Mismatched `installId` -> `valid: false, reason: 'install_mismatch'`, add-on routes return `404`, `/api/health` includes `'install_mismatch'` and omits the UUID string
   - Absent `installId` -> `valid: true`
2. **Run tests to verify they fail:** `node --import tsx --test tests/core/license.test.ts tests/core/health.test.ts` (expected: `installId` ignored / missing `install_mismatch`).
3. **Implement minimal code:** Update `LicenseClaims` and `verifyLicense` in `src/core/license/license.ts`, wire `installId` into `scripts/license-issue.ts` and `/api/health`, and document casual-copy scope in `docs/licenses/README.md`.
4. **Run tests to verify they pass:** `node --import tsx --test tests/core/license.test.ts tests/core/health.test.ts && npm run verify` (expected: pass).
5. **Commit:** `git add src/core/license/license.ts scripts/license-issue.ts src/app/api/health/route.ts docs/licenses/README.md tests/core/license.test.ts tests/core/health.test.ts && git commit -m "feat(license): enforce optional installId claim in verifyLicense and health"`
