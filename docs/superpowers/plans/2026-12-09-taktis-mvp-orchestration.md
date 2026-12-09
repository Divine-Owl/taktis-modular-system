# TAKTIS MVP Build Orchestration Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan package by package. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build and ship the 72-feature MVP of the TAKTIS modular system described in `docs/`, as six business modules plus Core, one self-hosted Next.js process over one SQLite database.

**Architecture:** Modular monolith with a shared kernel. Core owns identity, catalog, parties, merge, money, transport, scheduling, audit, files, licensing, installation, and the UI shell. Modules own their tables and expose reads through typed ports. Every mutating port joins the caller's transaction. Domain events are post-commit notifications only. External effects go through an outbox.

**Tech Stack:** Node 22, npm, Next.js 15 App Router, React 19, TypeScript strict, better-sqlite3, Drizzle ORM and Drizzle Kit, Tailwind CSS, Zod, `node:test` run through `tsx`. No other runtime dependency without approval.

**Spec:** `docs/README.md`, `docs/00-architecture.md`, `docs/01-feature-ownership.md`, `docs/02-integrations.md`, `docs/03-non-goals.md`, `docs/04-decisions.md`, `docs/05-scope-truncation.md`, `docs/modules/*.md`. The spec is frozen for the build; the code follows it, and a contradiction is a stop condition, not a local judgment call.

## Global Constraints

1. One process, one SQLite file, WAL mode, `foreign_keys=ON`, `busy_timeout=5000`. One writer at a time.
2. Runtime is Node 22, pinned in `.nvmrc` and matched by the container. Node 26 fails to build `better-sqlite3`; do not develop on it.
3. Money is integer IDR. No floating point in totals, margins, tax, or HPP.
4. Timestamps are ISO-8601 UTC text. Rendering uses `Asia/Jakarta` from business settings.
5. Primary keys are UUIDv4 text from `crypto.randomUUID()`. No integer autoincrement for domain tables.
6. Phone numbers normalize to E.164 with `+62` as the default country. One normalizer in the kernel; no module reimplements it.
7. Every action, route handler, and port input validates with Zod at the boundary.
8. Every mutating port takes `tx: Tx` as its last argument and joins the caller's transaction. A port implementation never calls `BEGIN` or `COMMIT`.
9. Optional ports return `PortResult<T>`. A missing provider binds a null adapter and reports absence; it does not throw.
10. Events are post-commit notifications. A handler may invalidate a view or refresh a projection. It never writes a business record. External effects use the outbox.
11. A module never imports another module's schema, service, or page file. A module never reads another module's table. A module never calls an external provider directly.
12. Scope is the 72 MVP features from `docs/05-scope-truncation.md`. The 11 add-ons stay behind license gates. The 9 LATER features are not built.
13. UI copy is Indonesian. Code, comments, commit messages, and docs are English. No em dashes in user-facing copy.
14. Tests use a temporary SQLite file per test file. No network calls in tests; provider adapters are faked at the HTTP boundary.
15. Secrets come from environment variables. Provider credentials are encrypted at rest and never returned by an API.
16. Every package ends with typecheck and tests green, then one commit. Unverified work is never merged.

Frozen dependencies: `next`, `react`, `react-dom`, `better-sqlite3`, `drizzle-orm`, `drizzle-kit`, `tailwindcss`, `zod`, `lucide-react`, `typescript`, `tsx`, `@types/node`, `@types/react`, `@types/react-dom`, `@types/better-sqlite3`.

`lucide-react` is on the list because the baseline's components already import it; removing it would mean editing the shell for no functional gain. `zod` is on the list because constraint 7 requires it and the baseline does not have it. Tailwind stays at 3, matching the baseline's config.

## Decisions this plan makes

| Decision | Value | Reason |
|---|---|---|
| IDs | UUIDv4 text | No coordination, safe in imports, no extra dependency |
| Source layout | `src/core` and `src/modules/*` | Matches the baseline; no import churn across 37 files |
| Baseline | Keep the UI shell and pages, replace the data layer | The baseline has 17 tables, no ports, no `tx`, and no tests; its IDs, timestamps, and stock column contradict the constraints |
| Party ownership | `core_parties` in Core; CRM keeps profiles | One party per human across Sales, CRM, and Chatbot. The baseline's `crm_customers` is dropped at P6.1 |
| Node | 22, pinned in `.nvmrc`, matching the container | `better-sqlite3` 11.x does not compile on Node 26; verified working on 22.23.5 |
| Time storage | ISO-8601 UTC text | Sortable, debuggable in SQLite, no timezone library |
| Money | integer IDR | Matches docs, no rounding drift |
| Phone | E.164, default `+62` | One customer, one key across Sales, CRM, Chatbot |
| Validation | Zod | One schema library, already implied by the stack decision |
| Password hash | `node:crypto` scrypt, per-user 16-byte salt, `timingSafeEqual` | No native dependency |
| Session | 32-byte random token, SHA-256 stored, httpOnly, SameSite=Lax, 30 days | Simple, revocable |
| License | Ed25519 over a JSON file, public key compiled at build time, ranges `^X.Y` or exact | Embedded key matches ADR-015; no phone-home, no semver dependency |
| Missing or expired license | Boot read-only with an activation screen; `TAKTIS_IGNORE_LICENSE=1` honored only when uid is 0 | Fail closed for staff, root bypass documented |
| Module discovery | Static generated registry from `src/modules/*/manifest.ts` | One owner, no merge conflicts |
| Test runner | `scripts/run-tests.ts` spawns `node --import tsx --test` with discovered files | Deterministic file discovery |
| Container base | `node:22-bookworm-slim`, multi-stage, uid 10001 | glibc for better-sqlite3 |
| Search | SQL `LIKE` with escaped wildcards | No FTS in the MVP |
| CSV | Local RFC 4180 subset parser, UTF-8, BOM tolerated | No dependency, predictable errors |
| Lockout | 5 failed logins lock the account for 15 minutes | Matches CR-02, gives the owner a way back in |

### Spec gaps this plan resolves

Two gaps surfaced while mapping packages.

1. **Default location lookup.** Every stock call takes `locationId`, but no port returned it and no module may read `wh_locations`. Resolved: ADR-019 adds a read-only `LocationPort` with `default()` and `list()`, provided by Warehouse, consumed by Sales, Production, and Chatbot. Null adapter returns `unavailable`. Approved before execution.
2. **NotificationPort wording.** `docs/02-integrations.md` said "in-app and owner alerts, stored in notification center", while `docs/00-architecture.md` and `docs/03-non-goals.md` say owner WhatsApp alerts only and no in-app inbox. Resolved in the spec: owner alerts only. P1.10 builds owner alerts only.

P0.5 freezes both in types. If either is reopened, P1.10 and the Sales, Production, and Chatbot packages change before G1.

## Review Focus

These are the failure modes the spec implies but no single task's happy path covers. Each line names its owner package and the test that pins it.

1. Two confirmations of the same order at the same time on one connection. Expect one stock deduction, one stored result, no `SQLITE_BUSY` leak. Owner: P2.4, P3.4.
2. A consumer screen when its provider module is not installed. Expect the documented empty or unavailable state, never a crash or a missing-table error. Owner: P1.13, P3.8, P6.5, P7.4.
3. Missing, expired, or partially licensed installs. Expect read-only boot for expired, add-on routes and migrations off until licensed, and no license check bypass by a normal user. Owner: P1.13, P8.1.
4. Duplicate provider callbacks and outbox retries. Expect one message or order, stored idempotency response, and at-least-once external delivery without duplicate effects. Owner: P1.9, P1.11, P7.1.
5. Import and search with real Indonesian data: long names, mixed case, `+62`/`0`/`62` phone variants, quoted CSV, BOM, duplicate phones. Expect normalization, per-row errors, and no partial commit. Owner: P1.5, P2.6, P6.7.

---

## 1. Definition of done

A package is done when its tests pass, typecheck passes, the verifier confirms the diff matches the Files list, and the commit is merged.

A phase is done when `npm run verify` passes on the integration branch, the phase gate script passes, and the boundary tests that belong to that phase pass.

The MVP is done when:

1. A clean host installs from the runbook with Docker Compose and serves `/api/health` with `ok: true`.
2. Core plus any subset of the six modules installs without a missing-table or missing-port error.
3. All 72 MVP features have at least one automated acceptance test tied to their feature ID.
4. The 11 add-ons are off by default, apply their migrations only when licensed, and leave base behavior unchanged when off.
5. A backup runs, a restore succeeds on a fresh volume, and the restored app passes the same health and login checks.
6. The `docs/03-non-goals.md` boundary tests pass as integration tests.
7. The final audit finds no feature ID from the LATER set in shipped code.

## 2. Work breakdown

Phases run in order. Packages inside a phase may run in parallel only as the lanes below allow.

| Phase | Content | Packages | Est. days | Gate |
|---|---|---|---|---|
| P0 | Baseline, toolchain, contracts, phase plans | 7 | 4 | G0 |
| P1 | Core kernel and shell | 16 | 15 | G1 |
| P2 | Warehouse | 10 | 6 | G2 |
| P3 | Sales | 11 | 8 | G3 |
| P4 | Production | 7 | 5 | G4 |
| P5 | Content | 6 | 4 | G5 |
| P6 | CRM | 9 | 5 | G6 |
| P7 | Chatbot | 8 | 6 | G7 |
| P8 | Add-ons | 10 | 11 | G8 |
| P9 | Release readiness | 7 | 5 | G9 |

Critical path: P0, P1, P2.4, P3.4, G3, P8.1 to P8.3, G8, P9.

Lanes after G1:

| Lane | Builder | Packages | Starts when |
|---|---|---|---|
| K | Builder A | P1.1 to P1.15 | P0 gate |
| W | Builder B | P2.1 to P2.9 | G1 |
| S | Builder C | P3.1, P3.2, P3.5 to P3.10 | G1; P3.3 and P3.4 after P2.4 |
| P | Builder B or D | P4.1 to P4.6 | P2.4 |
| C | Builder D | P5.1 to P5.5 | G1 |
| M | Builder E | P6.1 to P6.8 | G1 |
| B | Builder F | P7.1 to P7.7 | G1; P7.4 after P3.8 |
| A | Builder B or C | P8.1 to P8.9 | G3, G4, G5, G6, G7 as relevant |

At most three builders run at once. Kernel has one writer. A builder owns a directory, not a feature across directories.

Parallel rules:

1. A package may start only when every dependency package is merged and verified.
2. A builder works on one package at a time and one branch at a time.
3. Two builders never touch the same file. Shared files are orchestrator-owned.
4. A consumer may build against a fake port implementation before the provider lands, but its integration test waits for the provider package.
5. Add-ons never start before their base module's gate.

## 3. Orchestration protocol

### 3.1 Roles

| Role | Model | Owns | Never does |
|---|---|---|---|
| Orchestrator | Current session, `polygate/deepseek-v4.1-flash-free` | Plan, dispatch, merge, gate runs, state file, final report | Write product code |
| Planner | `polygate/kilo-beam-contributor` | Phase plans, contract clarifications, risk review | Implement packages |
| Builder, lane 1 | `polygate/deepseek-v4.1-flash-free` | Exactly one package, and every package on the hard list below | Edit outside its Files list, change interfaces, merge |
| Builder, lane 2 | `polygate/mimo-v2.6-flash-free` | Exactly one bulk package | Edit outside its Files list, change interfaces, merge |
| Builder, lane 3 and escalation | `polygate/kilo-beam-contributor` | Exactly one bulk package; takes over any package DeepSeek fails twice | Edit outside its Files list, change interfaces, merge |
| Verifier | `polygate/kilo-glyph-cluster` by default, `polygate/kilo-beam-contributor` when Glyph built. Never the builder's model, never the orchestrator's model | Re-run commands, diff scope review, boundary audit | Fix code, approve its own work |
| Scout | `polygate/kilo-nemotron-3.5-lightning` | File maps, symbol scans, commit messages, mechanical greps | Write any file, or make design decisions |
| Vision | `polygate/kilo-nemotron-3.5-super-vl` | Screenshots, human-judgment visual QA | Code changes, or layout verdicts that a Playwright assertion can settle |
| Last resort | `polygate/auto` | Overflow when a lane model is rate-limited | Serve as verifier or issue a gate verdict |

### 3.1.1 The hard list

"Hard" was an adjective with no definition, which the orchestrator cannot apply. A package is hard when it owns a transaction boundary, a concurrency invariant, or money arithmetic. The list is fixed here; everything else is a bulk package.

| Package | Why it is hard |
|---|---|
| P1.1 | Nested transactions, one writer, pragma correctness |
| P1.6 | Multi-module atomic repoint in one transaction |
| P1.7 | Integer money, remainder direction, gap-free sequences |
| P1.9 | At-least-once dispatch, webhook idempotency, dead letter |
| P1.13 | License verification, add-on gating, null adapters, boot states |
| P2.2 | Append-only ledger where level must equal the sum |
| P2.4 | Concurrent reservations against one stock row |
| P3.4 | Cross-module transaction with side effects on failure |
| P4.3 | Reservation inside a batch start, rollback on shortage |
| P4.4 | Consume and receive in one transaction, safe to retry |
| P8.3 | Signed callbacks, reconciliation, duplicate charges |
| P8.9 | Immutable money snapshot that must not recalculate |

### 3.1.2 Model evidence

Before P0.1, eight Polygate models ran the same package-shaped task: implement `splitIdr(total, parts)` for integer IDR with a spec that includes a negative total, a remainder rule, and a required `RangeError` on bad `parts`. An independent checker imported each result and ran 13 cases, so a self-reported exit code could not pass a broken file.

| Model | Verdict | Note |
|---|---|---|
| `deepseek-v4.1-flash-free` | pass | Best implementation: `BigInt` plus a `Number.isSafeInteger` guard |
| `kilo-beam-contributor` | pass | `BigInt`, clean, no safe-integer guard |
| `mimo-v2.6-flash-free` | pass | `BigInt`, correct, but flips the negative split |
| `kilo-glyph-cluster` | pass | `Math.trunc(total / parts)` drifts past 2^53 |
| `kilo-nemotron-3-ultra-550b` | partial | Correct sums, skipped the required integer check on `parts` |
| `kilo-toolcall` | fail | Truncated 3-line file, no tests |
| `subq-savant-1.4-free` | fail | Upstream 400 on the tool-call payload |
| `tidepool-alpha-free` | fail | Model unavailable |

Four working models, all free tier. DeepSeek takes the hard list because it produced the best implementation and the only safe-integer guard; nothing in the probe suggests Beam is stronger at difficult work, and assigning the hardest packages elsewhere would be reasoning from the model name. Beam takes a bulk lane, the planning, and the DeepSeek escalation. MiMo takes the second bulk lane. DeepSeek does not verify because the orchestrator runs on it, and a verifier that shares the orchestrator's model confirms its misreadings instead of catching them.

Planning is the one role with no probe evidence. It is assigned to Beam because planning is a different skill from implementation and nothing tested it, not because the probe supports it. If P0.7's plans come back thin, the planner changes before Phase 1 starts.

The probe also found a spec gap. Beam returns `splitIdr(-7,4) = [-2,-2,-2,-1]` and MiMo returns `[-1,-2,-2,-2]`; both sum to -7, and the spec did not say which is correct. P1.7 now freezes the mirror rule, so a refund reverses a charge line for line. Expect more of these. A probe that disagrees with itself is cheaper than two modules that disagree in production.

Not probed: nothing. All eight builder candidates and all four support routes were tested.

### 3.1.3 Scout and Vision routes

Two more probes. The scout task was mechanical extraction with a trap: `docs/05-scope-truncation.md` holds 11 ADD-ON feature IDs plus one glossary row that also matches a naive grep. The vision task was a rendered card with a deliberate overflow defect, a badge count, and four table values that must sum to the badge.

| Model | Role | Verdict |
|---|---|---|
| `kilo-nemotron-3.5-lightning` | Scout | All three answers correct. Created an unrequested file in the repo root |
| `nemotron-3.5-lightning-free` | Scout | Unusable: upstream rejected its tool call |
| `kilo-nemotron-3.5-super-vl` | Vision | 5 of 5, including the overflow defect |
| `nemotron-3.5-super-vl-free` | Vision | 4 of 5; said no overflow while the SKU ran 130 px past the card edge |

The scout result is why the brief template now forbids unlisted files: accuracy was perfect, hygiene was not, and a stray file in a builder's tree is a merge conflict waiting to happen. The vision result is why layout defects go to Playwright: on identical pixels one model saw the overflow and the other did not, so a vision verdict is a second opinion and never a gate.

Heuristic from the head-to-heads, not a rule: where both a bare and a `kilo-` prefixed variant of the same model exist, prefer the `kilo-` one. It won both comparisons, 5 of 5 against 4 of 5, and a tool-call failure against a clean run. Two samples is thin, so treat it as a tiebreak when choosing between otherwise equal routes.

Routing rule: every agent runs on Polygate. No model from `apinex/*`, `orcarouter/*`, `coarena/*`, `nvidia/*`, `inception/*`, or `github-copilot/auto` ever sees this repository. It is commercial and closed, and the routing constraint is one provider, so a fallback to a different provider is a stop-and-ask, never a silent reroute. If every lane model is rate-limited at once, the build stops.

### 3.2 Package cycle

Every package in section 4 runs these steps. The package block supplies the Deliver, Files, Tests, and Exit values; phase order and the lane table supply the dependencies.

- [ ] **Step 1: Read.** Read the package block, the linked spec section, and the produced interfaces from earlier packages. Restate the exact signatures and event names in the build log.
- [ ] **Step 2: Write failing tests.** Write the tests named in the package block. Tests assert the behavior, not the implementation.
- [ ] **Step 3: Confirm failure.** Run `npm test <test path>`. Confirm it fails for the stated reason, not a compile error in the test harness.
- [ ] **Step 4: Implement.** Minimum code that satisfies the tests and the package's interfaces. No speculative options, no unused parameters.
- [ ] **Step 5: Verify locally.** Run the package test file and `npm run typecheck`. Both pass.
- [ ] **Step 6: Commit.** One conventional commit, for example `feat(warehouse): stock ledger and idempotent movements`.
- [ ] **Step 7: Report.** Return to the orchestrator: files changed, commands run with exit codes, tests added, what is not verified, blockers.

The orchestrator then dispatches a verifier with the same package block and the diff. The verifier reads the spec section named in the brief, not the brief alone: a brief that misstates the spec is the one failure a builder cannot catch, and it is worse when builder and orchestrator share a model. The verifier returns PASS or FAIL with evidence. Only PASS merges.

### 3.3 Brief template

Every builder brief is self-contained:

```
Role: builder. Package: <id and title>.
Spec: <exact file and section>.
Files you own: <exact list>.
Interfaces consumed: <signatures copied from the plan>.
Interfaces produced: <signatures>.
Tests to write: <names and assertions>.
Commands: npm test <path>; npm run typecheck.
Done when: tests pass, typecheck passes, commit created.
Return: files, commands with exit codes, unverified items, blockers.
Do not: edit files outside the list, create any file that is not on the list (including notes, scratch files, and extraction output), change a frozen interface, add a dependency, touch another branch. Findings go in the reply, not on disk.
```

### 3.4 File ownership

| Owner | Paths |
|---|---|
| Orchestrator | `package.json`, `package-lock.json`, `tsconfig*.json`, lint config, `docker/**`, `scripts/**`, `src/core/manifest/registry.generated.ts`, `docs/**`, state file |
| Builder K | `src/core/**`, `src/app/(auth)/**`, `src/app/(app)/**` shell routes, `src/components/ui/**`, `drizzle/core/**`, `tests/core/**` |
| Builder W | `src/modules/warehouse/**`, `src/app/(app)/warehouse/**`, `drizzle/warehouse/**`, `tests/warehouse/**` |
| Builder S | `src/modules/sales/**`, `src/app/(app)/sales/**`, `drizzle/sales/**`, `tests/sales/**` |
| Builder P | `src/modules/production/**`, `src/app/(app)/production/**`, `drizzle/production/**`, `tests/production/**` |
| Builder C | `src/modules/content/**`, `src/app/(app)/content/**`, `drizzle/content/**`, `tests/content/**` |
| Builder M | `src/modules/crm/**`, `src/app/(app)/crm/**`, `drizzle/crm/**`, `tests/crm/**` |
| Builder B | `src/modules/chatbot/**`, `src/app/(app)/chatbot/**`, `drizzle/chatbot/**`, `tests/chatbot/**` |

A request to change a file outside the list stops the package and goes to the orchestrator.

One exception: after G1, an add-on package may own the specific kernel adapter file named in its block (`src/core/payments`, `src/core/marketplace`, `src/core/social`, `src/core/export/zip.ts`). It owns no other kernel file, and Builder K is idle on new kernel work at that point.

### 3.5 Branch, merge, and commit policy

1. Branch `pkg/<id>` from `phase/<n>`, and `phase/<n>` from `main` at the start of the phase.
2. Verifier PASS, then orchestrator rebases and merges with `--no-ff`.
3. After each merge, the orchestrator runs the package exit command plus `npm run typecheck`.
4. Phase gates tag `gate/g<N>` and are never force-pushed.
5. Migration files are append-only. A merged migration is never edited; a correction is a new migration.
6. The generated registry is regenerated by the orchestrator after each module merge and committed alone.
7. Package branches merge into `phase/<n>`, not `main`. At each gate one pull request `phase/<n>` to `main` is opened, reviewed, and merged. Ten pull requests, not ninety-one.
8. The GitHub MCP handles pull requests, review comments, tags, and releases. Local `git` handles branches, commits, and rebases, because 91 packages through the API is slower and noisier than a shell.
9. The repository is private. Every push uses `gh`'s credential helper. No package, diff, or log line leaves this machine except to that private remote. MCP servers that are not `github`, `context7`, or `playwright` receive no repository content.

### 3.6 State

`docs/superpowers/plans/taktis-mvp-state.json` is created at execution start:

```json
{"packages":{"P0.1":{"status":"pending","branch":null,"commit":null,"verifier":null,"notes":""}},"gates":{}}
```

Status values: `pending`, `active`, `built`, `verified`, `merged`, `blocked`. The orchestrator updates it after every verifier decision. A package is never dispatched while `active`.

### 3.7 Escalation and stop conditions

1. A builder fails the same package twice: reassign it with the failure evidence. A hard-list package goes to Beam. A bulk package goes to whichever lane is free. Do not retry the same model, and never retry on a model outside the four that passed the probe.
2. Two models have each failed twice on the same package: stop and ask the human with evidence and two options. The probe cohort is the ceiling; nothing sits above it and no untested model is improvised.
3. A frozen contract must change (port signature, event name, table owner): stop and ask. Never change it inside a package.
4. A new runtime dependency is needed: stop and ask.
5. A package would touch a LATER feature: reject and cite `docs/05-scope-truncation.md`.
6. The baseline repository cannot be recovered at the documented commit: stop and ask whether to scaffold from docs.
7. Any security finding in auth, license, webhook, or credentials: the model that did not produce the finding builds the fix, the other verifies, human reviews before merge.
8. A gate fails: fix before starting the next phase. No phase overlap across a failed gate.

### 3.8 Reporting

After every phase gate, report: packages merged, gate commands and exit codes, what passed, what is unverified, open questions, next three packages. No claims without a command and an exit code.

## 3.8 Tooling, verified

Preflight run on 2026-12-09 before any execution. Results are facts, not intentions.

| Check | Command or tool | Result |
|---|---|---|
| Git | `git --version` | 2.56.1 |
| GitHub auth | `gh auth status` | logged in as `Divine-Owl`, token in keyring |
| Baseline remote | `git ls-remote` | `c2f2fc1397bc1c60725449d0c67239c8ca443f3e` on `main` |
| Baseline clone | `git clone --depth 1` | 46 files, 88 KB, 37 TS files, 1,566 lines |
| Repo visibility | `gh repo view --json visibility` | `PRIVATE` |
| GitHub MCP | `github.get_me` | responds; 50 tools including PR review, merge, tags |
| Context7 MCP | `resolve-library-id` for Drizzle | resolves `/drizzle-team/drizzle-orm-docs` |
| Playwright MCP | tool listing | 25 tools, screenshot and snapshot present |
| Chromium | headless screenshot | renders at `~/.cache/ms-playwright/chromium-1255` |

Per phase, the tool that owns each question:

| Phase | MCP and skill | Purpose |
|---|---|---|
| P0 | `github`, `context7` | repo setup, Next 15 and Drizzle API checks, PR plumbing |
| P0.7 | `writing-plans`, `context7` | phase plans grounded in real library APIs |
| P1 to P7 | `context7`, `playwright` | library API checks before a package writes code; bounding-box assertions for every UI package |
| P4, P6, P7 | `sequential-thinking` | reservation, pipeline, and handoff state machines only |
| P8 | `context7`, `tinyfish` | provider API docs; tinyfish only when Context7 has no match |
| P9 | `playwright`, `github`, `tinyfish` | pilot screenshots, release tags, PR, operator docs |

Rules that follow from the failures found in probing:

1. `context7` is called before writing any code that touches Next, Drizzle, better-sqlite3, or a provider API. It is not called for general TypeScript.
2. `playwright` asserts geometry. `browser_snapshot` and bounding boxes settle overflow; a vision model does not.
3. `github` MCP handles PRs, reviews, tags, and releases. Local `git` handles branches and commits, because 91 packages over the API is slower and noisier than a shell.
4. `sequential-thinking` is invoked only for state machines with three or more interacting constraints. It is not a preamble.
5. MCP calls are scoped. No whole-file dumps, no full page snapshots when a selector query answers the question.

Skills used, mapped to the point in the cycle they apply:

| Skill | Applied at |
|---|---|
| `subagent-driven-development` | Orchestrator loop: dispatch, verify, merge per package |
| `test-driven-development` | Every builder, steps 2 to 4 of the package cycle |
| `systematic-debugging` | Any package with two failed attempts before escalation |
| `requesting-code-review` | Phase gates, before the gate report |
| `verification-before-completion` | Every report to the human, every gate claim |
| `using-git-worktrees` | Only if two lanes need the same repo concurrently |

## 4. Package specifications

Notation: `Tests` lists the exact assertions. `Exit` is the command that must pass in addition to `npm run typecheck`. `npm test <path>` runs one test file.

### 4.0 Feature coverage

Every MVP feature has one owning package. The 11 add-ons are built in P8; the 9 LATER features appear nowhere.

| Phase | MVP feature IDs | Count | Packages |
|---|---|---|---|
| P1 | CR-01 to CR-13, CR-15 to CR-19 | 18 | P1.3 to P1.15 |
| P2 | WH-01 to WH-11 | 11 | P2.1 to P2.9 |
| P3 | SL-01 to SL-06, SL-08, SL-10, SL-12, SL-14 | 10 | P3.1 to P3.10 |
| P4 | PR-01 to PR-05, PR-07, PR-08 | 7 | P4.1 to P4.6 |
| P5 | CT-01 to CT-04, CT-07, CT-10 | 6 | P5.1 to P5.5 |
| P6 | CM-01 to CM-09, CM-11 | 10 | P6.1 to P6.8 |
| P7 | CB-01 to CB-08, CB-11, CB-12 | 10 | P7.1 to P7.7 |
| P8 | CR-14, CR-20, PR-06, SL-07, SL-09, SL-11, CT-05, CT-06, CT-08, CM-10, CB-09 | 11 | P8.1 to P8.9 |
| **Total** | | **72** | |

Each test that implements a feature puts its ID in the test title. `npm run audit:docs` at P9.6 fails if a shipped feature ID is missing from this table or a LATER ID appears in code.

### Phase 0: Baseline and contracts

#### P0.1 Recover the baseline repository
Deliver: the repository at the documented commit as the build workspace, and a recorded baseline audit.
Files: none in the product; write `docs/superpowers/plans/baseline.md`.
Tests: none; this is an audit.
Steps: clone `github.com/Divine-Owl/taktis-modular-system` at `c2f2fc1`; count TypeScript lines; run `npx tsc --noEmit` and `npx next build` under Node 22; record exact failures and file lines.
Exit: `baseline.md` contains the commit hash, LOC, and both command outputs.
Stop: if the commit is unavailable, stop and ask.

Findings already recorded on 2026-12-09, so the package starts from facts rather than repeating them:

| Fact | Value |
|---|---|
| Commit | `c2f2fc1397bc1c60725449d0c67239c8ca443f3e`, `main`, private repo, 46 files, 88 KB |
| Code size | 37 TS files, 1,566 lines (README claims 1,597) |
| Schema | 17 tables, 0 migrations, 0 tests, no lockfile |
| `npm install` | exit 0 under Node 22.23.5; fails to compile `better-sqlite3` on Node 26.13.1 |
| `tsc --noEmit` | exit 2, one error: `src/modules/sales/service.ts:57` emits `sales.order.completed` without `grossTotal` |
| `next build` | exit 1, same error |
| Divergences | timestamp IDs (`prd_${Date.now()}`), integer epoch timestamps, `wh_products.stock` as a mutable column, parties owned by CRM, no ports, no `tx`, no `zod` |

The baseline does not build and its event name is not in the frozen catalog. Both are recorded in `baseline.md`; neither is fixed in P0.1.

#### P0.2 Toolchain, scripts, CI, environment
Deliver: reproducible toolchain and the scripts every later package calls.
Files: `package.json`, `package-lock.json`, `tsconfig.json`, `.nvmrc`, `.env.example`, `scripts/run-tests.ts`, `scripts/verify.ts`, `scripts/check-boundaries.ts`, `.github/workflows/ci.yml`.
Tests: `tests/toolchain.test.ts` proves `npm test` discovers and runs a `.test.ts` file, a failing test fails the command, and `check-boundaries` fails when `src/modules/warehouse` imports `src/modules/sales`.
Steps: pin Node 22; add `dev`, `build`, `start`, `typecheck`, `test`, `verify`, `db:migrate`, `db:generate`; `verify` = typecheck, boundary check, test, build; CI runs `npm ci` and `npm run verify`.
Exit: `npm run verify` exits 0 on the baseline plus the toolchain test; the forbidden-import fixture makes `verify` exit non-zero; CI config parses.

Prerequisite: the baseline must compile before `verify` can be green. Fix `sales/service.ts:57` minimally by passing the computed `grossTotal`, and rename `sales.order.completed` to `sales.order.confirmed` so the emit matches the catalog. Do not refactor the file; P3.4 replaces this code. Commit that fix alone, before the toolchain commit, so the diff shows exactly one cause.

#### P0.3 Test harness and temp database
Deliver: a helper that creates a migrated temporary SQLite database per test file and removes it.
Files: `tests/helpers/db.ts`, `tests/helpers/fixtures.ts`.
Tests: two tests in parallel get different files; migrations apply from zero; teardown deletes the file and WAL sidecars.
Exit: `npm test tests/helpers/db.test.ts`.

#### P0.4 Migration runner and schema versioning
Deliver: an ordered migration runner that applies per-module SQL and records `schemaVersion`.
Files: `scripts/migrate.ts`, `src/core/db/migrate.ts`, `tests/fixtures/migrations/0001_core.sql`, `tests/fixtures/migrations/0002_addon.sql`.
Tests: applying twice is a no-op; a failing migration rolls back and leaves the version unchanged; a fixture add-on migration applies only when its add-on is in the license.
Note: the fixture migrations belong to the test harness. The real `drizzle/core` set starts at P1.2, and no merged migration is edited afterward.
Exit: `npm test tests/core/migrate.test.ts`.

#### P0.5 Freeze kernel contracts
Deliver: compiling type declarations for every port, `Tx`, `PortResult`, the event catalog, and the manifest, with no implementation. Confirms the two spec-gap resolutions above.
Files: `src/core/ports/*.ts`, `src/core/events/catalog.ts`, `src/core/manifest/types.ts`, `tests/core/contracts.test.ts`.
Tests: every port in `docs/02-integrations.md` exists by name; `LocationPort.default` and `LocationPort.list` exist; mutating methods require a trailing `tx`; `PortResult` has the four failure reasons; event names match the catalog exactly; a sample module manifest type-checks.
Exit: `npm test tests/core/contracts.test.ts`.
Note: the type declarations are copied from the spec, not invented. `LocationPort` is approved as ADR-019 and the notification wording is aligned with ADR-012; this gate freezes both in types.

#### P0.6 Decision record and dependency lock
Deliver: ADR-020 with this plan's decisions, and a lockfile that matches the frozen dependency list.
Files: `docs/04-decisions.md` (append ADR-020), `package.json`.
Tests: a script asserts no dependency outside the frozen list, excluding transitive entries.
Exit: `npm run verify`.

#### P0.7 Author and freeze Phase 1 and Phase 2 plans
Deliver: step-level implementation plans for P1 and P2, derived from this document, reviewed by a verifier.
Files: `docs/superpowers/plans/2026-12-09-taktis-core.md`, `2026-12-09-taktis-warehouse.md`.
Tests: none; the gate is review.
Exit: both plans exist, each package maps to a spec section and a test file, no TBD lines.

Gate G0: P0.1 to P0.7 merged; `npm run verify` passes; baseline recorded; plans frozen.

### Phase 1: Core kernel and shell

#### P1.1 Database client, transaction handle, pragmas
Deliver: one connection factory, WAL and safety pragmas, and a transaction helper that serializes writers.
Files: `src/core/db/client.ts`, `src/core/db/tx.ts`, `tests/core/db.test.ts`.
Tests: pragmas set; two nested `withTx` calls share the outer transaction; a thrown error rolls back every write; a second concurrent writer waits and then succeeds.
Exit: `npm test tests/core/db.test.ts`.

#### P1.2 Core schema and migrations
Deliver: all 20 Core tables with FKs, unique indexes, and check constraints.
Files: `src/core/db/schema/*.ts`, `drizzle/core/0001_init.sql`, `tests/core/schema.test.ts`.
Tests: tables exist; `core_parties.merged_into_id` self-FK; unique SKU and barcode; one-row settings enforced; deleting a party with references is restricted.
Exit: `npm test tests/core/schema.test.ts`.

#### P1.3 Authentication, users, roles, permissions

**IDs:** CR-02, CR-03

Deliver: login, logout, lockout, sessions, fixed owner and staff roles, permission map, route guard.
Files: `src/core/auth/*.ts`, `src/app/(auth)/login/page.tsx`, `src/app/api/auth/*/route.ts`, `src/core/auth/permissions.ts`, `tests/core/auth.test.ts`.
Tests: correct password creates a session; five failures lock; lockout expires; session cookie is httpOnly; logout invalidates; staff lacks an owner-only permission and gets 403; session token is not stored in plaintext.
Exit: `npm test tests/core/auth.test.ts`.

#### P1.4 Shell, navigation, settings, states

**IDs:** CR-04, CR-15

Deliver: the app shell, nav from installed modules, permission-aware links, settings singleton, empty and error states.
Files: `src/app/(app)/layout.tsx`, `src/components/ui/*.tsx`, `src/app/(app)/settings/page.tsx`, `src/core/settings/*.ts`, `tests/core/settings.test.ts`.
Tests: settings are a single row and persist; nav hides a module that is not installed; permission gate hides an unauthorized link; empty state renders when a list is empty.
Exit: `npm test tests/core/settings.test.ts`.

#### P1.5 Catalog and party directory

**IDs:** CR-06, CR-07 (directory)

Deliver: product CRUD, party CRUD, tags, phone normalization, duplicate warning, CSV import/export of both.
Files: `src/core/catalog/*.ts`, `src/core/parties/*.ts`, `src/core/parties/phone.ts`, `src/core/csv/*.ts`, `src/app/(app)/catalog/**`, `src/app/(app)/parties/**`, `tests/core/parties.test.ts`.
Note: `src/core/csv` is the only CSV parser. Warehouse and CRM imports reuse it; they never add their own.
Tests: `0812...`, `62812...`, and `+62812...` normalize to one value; invalid phone rejected; duplicate phone warns but does not block; SKU unique; import with quoted names, BOM, and one bad row commits zero rows; long Indonesian names round-trip.
Exit: `npm test tests/core/parties.test.ts`.

#### P1.6 Party merge execution

**IDs:** CR-07 (merge)

Deliver: merge transaction, merge log, `merged_into_id`, cross-module repoint registry, `core.party.merged`, and an idempotent `PartyMergePort` runner.
Files: `src/core/parties/merge.ts`, `src/core/parties/merge-registry.ts`, `tests/core/merge.test.ts`.
Tests: two fake modules repoint in one transaction; a failure in the second rolls back the first; running merge twice is safe; losing party keeps `merged_into_id`; merge log records actor and time; event emits only after commit.
Exit: `npm test tests/core/merge.test.ts`.

#### P1.7 Money, tax, numbering
Deliver: integer money helpers, tax and rounding policy, document sequence allocator, Indonesian formatting.
Files: `src/core/money/*.ts`, `src/core/numbering/*.ts`, `tests/core/money.test.ts`.
Tests: formatting has no decimals; split and rounding are stable; tax uses the settings rate; a negative total mirrors the positive split, so `splitIdr(-7, 4)` is `[-2,-2,-2,-1]` and each line nets to zero against `splitIdr(7, 4)`; sequence per document type is gap-free inside a transaction; two concurrent allocations do not collide.
Note: the negative-split rule is frozen here because two probe implementations of the same spec disagreed on it. A refund must reverse a charge line for line, so the larger magnitude stays on the earliest parts in both directions.
Exit: `npm test tests/core/money.test.ts`.

#### P1.8 Audit and files

**IDs:** CR-08, CR-11

Deliver: append-only audit writer and a file store with type and size limits, checksums, and permission checks.
Files: `src/core/audit/*.ts`, `src/core/files/*.ts`, `src/app/api/files/**`, `tests/core/files.test.ts`.
Tests: a write records actor, action, entity; audit rows cannot be updated or deleted through the API; oversized and disallowed types are rejected; checksum matches bytes; retrieval without permission returns 403.
Exit: `npm test tests/core/files.test.ts`.

#### P1.9 Events, outbox, dispatcher, inbound webhooks

**IDs:** CR-09

Deliver: typed in-process event bus, outbox writer in the caller's transaction, retrying dispatcher with dead letter, inbound webhook idempotency store.
Files: `src/core/events/bus.ts`, `src/core/outbox/*.ts`, `src/core/webhooks/in.ts`, `src/app/api/webhooks/**`, `tests/core/outbox.test.ts`.
Tests: an event fires only after commit; a handler failure does not roll back the business write; outbox survives restart and retries with backoff; after five failures it is dead-lettered; the same inbound idempotency key returns the stored response and performs one write; duplicate outbound delivery dedupes on `eventId`.
Exit: `npm test tests/core/outbox.test.ts`.

#### P1.10 Scheduler, jobs, owner notifications

**IDs:** CR-10, CR-19

Deliver: job registry, lease-based worker in the app process, run history, and owner alerts over transport with one alert per condition.
Files: `src/core/jobs/*.ts`, `src/core/notifications/*.ts`, `src/app/(app)/jobs/page.tsx`, `tests/core/jobs.test.ts`.
Tests: a leased job runs once with two workers; a crashed lease expires and reruns; run history records success and failure; the same alert condition does not send twice; no in-app inbox route exists. Alerts use a fake transport until P1.11 lands.
Exit: `npm test tests/core/jobs.test.ts`.

#### P1.11 Provider credentials and WhatsApp transport

**IDs:** CR-12, CR-13

Deliver: encrypted credential store, test and rotate actions, WhatsApp adapter, templates, delivery status, 24-hour window enforcement.
Files: `src/core/integrations/credentials.ts`, `src/core/messaging/*.ts`, `src/core/messaging/whatsapp.ts`, `src/app/(app)/integrations/**`, `tests/core/messaging.test.ts`.
Tests: secrets are encrypted at rest and never returned; rotation keeps the old secret until the new test passes; sending outside the window without a template is blocked with a reason; provider failure retries through outbox and marks failed; a duplicate provider message id stores once.
Exit: `npm test tests/core/messaging.test.ts`.

#### P1.12 AI gateway

**IDs:** CR-14 (infrastructure, disabled)

Deliver: prompt execution behind a typed port, timeout, token budget, usage log, disabled by default.
Files: `src/core/ai/*.ts`, `tests/core/ai.test.ts`.
Tests: disabled returns `{ ok: false, reason: 'disabled' }`; timeout returns a typed error; usage is logged per module; no key is exposed; a module cannot pass a system prompt that bypasses the adapter contract.
Exit: `npm test tests/core/ai.test.ts`.

#### P1.13 License, install, add-on activation, registry, null adapters

**IDs:** CR-05

Deliver: Ed25519 verification, soft license failure (modules off, Core still writes), read-only boot on a failed migration, install and add-on flows, upgrade, generated module registry, null adapter binding.
Files: `src/core/license/*.ts`, `src/core/license/public-key.ts`, `src/core/install/*.ts`, `src/core/manifest/registry.generated.ts`, `scripts/generate-registry.ts`, `scripts/license-keygen.ts`, `scripts/license-issue.ts`, `tests/core/license.test.ts`.
Tests: valid license boots; expired disables module surfaces while Core still writes; tampered signature fails; a schema failure boots read-only, a non-root process cannot lift it, and uid 0 can; public key is compiled from the build argument, not read at runtime; installing a module applies migrations once; add-on off means routes 404 and migrations absent; add-on on applies only its migrations; upgrade failure rolls back and boots read-only; every null adapter returns its documented reason, including `PaymentPort` returning `manual_only` and `LocationPort` returning `unavailable`.
Exit: `npm test tests/core/license.test.ts` plus the null-adapter boundary tests.

#### P1.14 Health and dashboard host

**IDs:** CR-01, CR-16

Deliver: `/api/health` with the documented fields, one fixed summary card per installed module, no KPI math in Core.
Files: `src/app/api/health/route.ts`, `src/app/(app)/page.tsx`, `src/core/dashboard/*.ts`, `tests/core/health.test.ts`.
Tests: health reports version, db, migrations, modules, license, worker heartbeat, integration status; health stays ok when an optional provider is down; the dashboard renders one card per manifest and none for a missing module.
Exit: `npm test tests/core/health.test.ts`.

#### P1.15 Backup, restore, inbound API keys, base export

**IDs:** CR-17, CR-18, CR-20 (base)

Deliver: scheduled `VACUUM INTO` backup with file manifest, documented restore command, hashed API keys with path scopes and rate limit, and the base SQLite copy plus per-module CSV.
Files: `scripts/backup.ts`, `scripts/restore.ts`, `src/core/api-keys/*.ts`, `src/core/export/*.ts`, `tests/core/backup.test.ts`.
Tests: backup produces a readable database; restore into a fresh path passes health; a failed backup alerts the owner; an API key is shown once and stored hashed; wrong scope returns 403; rate limit returns 429; export CSV is valid UTF-8 with a header.
Exit: `npm test tests/core/backup.test.ts`.

#### P1.16 Gate G1
Deliver: kernel acceptance suite and a gate report.
Files: `tests/gates/g1.test.ts`, `docs/superpowers/plans/gates/g1.md`.
Tests: every boundary test that does not need a business module; install Core only and boot; login, logout, lockout; settings; catalog and party import; merge with two fake modules; outbox restart; license expiry disables module surfaces while Core stays writable (ADR-015).
Exit: `npm run verify`; `npm run gate:g1`.

Gate G1: all P1 packages merged; `npm run verify` and `npm run gate:g1` exit 0; gate report lists evidence and unverified items.

### Phase 2: Warehouse

#### P2.1 Schema, locations, levels

**IDs:** WH-01

Deliver: warehouse tables, one default location on install, level rows for active products, `locationId` everywhere, and the `LocationPort` provider.
Files: `src/modules/warehouse/schema.ts`, `src/modules/warehouse/locations.ts`, `src/modules/warehouse/ports/location.ts`, `drizzle/warehouse/0001_init.sql`, `tests/warehouse/schema.test.ts`.
Tests: install creates exactly one default location; `LocationPort.default` returns that row; `LocationPort.list` returns active locations; every level references a location and product; deleting a product with stock is restricted; a second location is a row, not a schema change.
Exit: `npm test tests/warehouse/schema.test.ts`.

#### P2.2 Movement ledger and idempotency

**IDs:** WH-02

Deliver: append-only movements, level cache updated in the same transaction, idempotency key unique index.
Files: `src/modules/warehouse/ledger.ts`, `tests/warehouse/ledger.test.ts`.
Tests: level equals sum of movements after a sequence; replaying a key writes once; a failed write leaves no movement and no level change; a negative adjustment below zero is rejected.
Exit: `npm test tests/warehouse/ledger.test.ts`.

#### P2.3 Adjustments and CSV stock count

**IDs:** WH-03, WH-04

Deliver: reason-coded adjustments, count import, expected versus counted variance, one-time posting.
Files: `src/modules/warehouse/adjustments.ts`, `src/modules/warehouse/counts.ts`, `tests/warehouse/counts.test.ts`.
Tests: adjustment requires a reason and writes one movement plus audit; count posts once; variance signs are correct; importing the same file hash twice is rejected.
Exit: `npm test tests/warehouse/counts.test.ts`.

#### P2.4 Reservations and StockPort

**IDs:** WH-06, WH-07

Deliver: reserve, release, consume, availability; `StockPort` implementation with the exact signature.
Files: `src/modules/warehouse/reservations.ts`, `src/modules/warehouse/ports/stock.ts`, `tests/warehouse/reservations.test.ts`.
Tests: reserve reduces available but not on hand; release restores; consume posts one outbound movement; two concurrent reserves for the same stock produce one success and one typed conflict; availability matches on hand minus reserved; every call requires `locationId`; replaying the reservation key is a no-op.
Exit: `npm test tests/warehouse/reservations.test.ts`.

#### P2.5 Low-stock alerts

**IDs:** WH-05

Deliver: per-product threshold, edge-triggered alert, re-arm after restock.
Files: `src/modules/warehouse/alerts.ts`, `tests/warehouse/alerts.test.ts`.
Tests: crossing below fires once; further deductions do not refire; restock above threshold re-arms; alert goes through the kernel notification port.
Exit: `npm test tests/warehouse/alerts.test.ts`.

#### P2.6 Opening stock import and barcode input

**IDs:** WH-08, WH-11

Deliver: CSV opening stock by SKU with per-row errors and file-hash idempotency; keyboard-wedge scan input.
Files: `src/modules/warehouse/import.ts`, `src/app/(app)/warehouse/**`, `tests/warehouse/import.test.ts`.
Tests: unknown SKU is reported and the row is skipped while valid rows commit; duplicate file hash is rejected; quoted SKU and UTF-8 BOM parse; scan input resolves an exact barcode and focuses the matching product.
Exit: `npm test tests/warehouse/import.test.ts`.

#### P2.7 Supplier stock-in

**IDs:** WH-09

Deliver: one stock-in form with supplier party, reference, lines, inbound movements, supplier history.
Files: `src/modules/warehouse/receipts.ts`, `src/app/(app)/warehouse/receipts/**`, `tests/warehouse/receipts.test.ts`.
Tests: receipt writes one movement per line and links the supplier; a duplicate reference with the same key is rejected; supplier history lists receipts; no purchase order state machine exists.
Exit: `npm test tests/warehouse/receipts.test.ts`.

#### P2.8 Valuation and movement report

**IDs:** WH-10

Deliver: stock value per location at HPP, movement history per product, CSV export.
Files: `src/modules/warehouse/reports.ts`, `tests/warehouse/reports.test.ts`.
Tests: value equals quantity times current HPP; multiple locations sum correctly; CSV matches the on-screen table; no charts.
Exit: `npm test tests/warehouse/reports.test.ts`.

#### P2.9 Warehouse UI, manifest, card
Deliver: pages, manifest with permissions, nav, one summary card.
Files: `src/modules/warehouse/manifest.ts`, `src/app/(app)/warehouse/**`, `tests/warehouse/manifest.test.ts`.
Tests: manifest validates; nav appears only when installed; card shows low-stock count and stock value from the module, not Core; permission denied hides actions; `PartyMergePort` repoints `wh_stock_receipts.supplier_party_id` inside a merge transaction.
Exit: `npm test tests/warehouse/manifest.test.ts`.

#### P2.10 Gate G2
Deliver: warehouse gate suite.
Tests: ledger invariant over a randomized sequence; double reserve; location requirement; low-stock edge; import boundaries; `StockPort` contract.
Exit: `npm run gate:g2`.

Gate G2: all P2 packages merged; `npm run verify` and `npm run gate:g2` exit 0.

### Phase 3: Sales

#### P3.1 Schema and channels
Deliver: orders, items, payments, shipments, channels; channel fee percent and order fee amount.
Files: `src/modules/sales/schema.ts`, `drizzle/sales/0001_init.sql`, `tests/sales/schema.test.ts`.
Tests: FKs to products and parties; money columns are integer; channel fee stored as amount on the order; order number unique.
Exit: `npm test tests/sales/schema.test.ts`.

#### P3.2 Order creation and snapshots

**IDs:** SL-01, SL-04, SL-05

Deliver: order form, line validation, price and HPP snapshots, owner-only price override, discount.
Files: `src/modules/sales/orders.ts`, `src/app/(app)/sales/orders/new/**`, `tests/sales/orders.test.ts`.
Tests: total equals lines minus discount; snapshot stays after catalog price change; staff override is rejected; zero and negative quantity rejected; party and product resolved through ports.
Exit: `npm test tests/sales/orders.test.ts`.

#### P3.3 Status machine

**IDs:** SL-02

Deliver: server-enforced transitions and reasons.
Files: `src/modules/sales/status.ts`, `tests/sales/status.test.ts`.
Tests: the full allowed matrix; illegal transition returns 409; cancelled is terminal pre-fulfilment; no returned state exists.
Exit: `npm test tests/sales/status.test.ts`.

#### P3.4 Confirm transaction with StockPort and outbox

**IDs:** SL-03

Deliver: confirm writes status, reservation, and WhatsApp outbox row in one transaction; idempotent confirm.
Files: `src/modules/sales/confirm.ts`, `tests/sales/confirm.test.ts`.
Tests: `LocationPort.default` supplies the location; insufficient stock aborts the entire transaction; success commits status, reservation, and one outbox row; second confirm returns the stored result and deducts once; a stock port failure maps to a typed error; `stock_verified=false` allowed only when Warehouse is absent.
Exit: `npm test tests/sales/confirm.test.ts`.

#### P3.5 Manual payments and proof

**IDs:** SL-06

Deliver: payment records with proof upload, derived paid status, over and underpayment flags.
Files: `src/modules/sales/payments.ts`, `src/app/(app)/sales/orders/[id]/payments/**`, `tests/sales/payments.test.ts`.
Tests: sum of payments below total is flagged; exact total sets paid; overpayment flagged; proof stored through `FilePort`; deleting a payment is not exposed.
Exit: `npm test tests/sales/payments.test.ts`.

#### P3.6 Invoice and receipt

**IDs:** SL-08

Deliver: sequential number, print layout, tax line, stable reprint.
Files: `src/modules/sales/invoice.ts`, `src/app/(app)/sales/orders/[id]/invoice/**`, `tests/sales/invoice.test.ts`.
Tests: number allocated once; reprint matches; tax uses settings; print CSS hides navigation; total equals the order total in integer IDR.
Exit: `npm test tests/sales/invoice.test.ts`.

#### P3.7 Shipments

**IDs:** SL-14

Deliver: one tracking number per order, editable until fulfilled, readable by Chatbot.
Files: `src/modules/sales/shipments.ts`, `tests/sales/shipments.test.ts`.
Tests: tracking saves and reads back; edit after fulfilment rejected; no courier API call exists.
Exit: `npm test tests/sales/shipments.test.ts`.

#### P3.8 OrderPort and degrade

**IDs:** SL-12

Deliver: `OrderPort.getStatus` and `listByParty` with the exact result shape.
Files: `src/modules/sales/ports/order.ts`, `tests/sales/order-port.test.ts`.
Tests: status, paid, fulfilled, total, timestamps; list ordered by date; limit respected; absent Sales binds the null adapter and returns `unavailable`.
Exit: `npm test tests/sales/order-port.test.ts`.

#### P3.9 Reports

**IDs:** SL-10

Deliver: sales list with totals by period, product, channel, net margin, CSV.
Files: `src/modules/sales/reports.ts`, `tests/sales/reports.test.ts`.
Tests: revenue equals sum of paid orders; margin equals price minus HPP minus fee; refunds absent from the base; CSV matches totals; numbers reconcile with the order list.
Exit: `npm test tests/sales/reports.test.ts`.

#### P3.10 Sales UI, manifest, card
Deliver: pages, manifest, nav, card.
Files: `src/modules/sales/manifest.ts`, `src/app/(app)/sales/**`, `tests/sales/manifest.test.ts`.
Tests: manifest validates; card shows today's revenue and unpaid count; permission gates; list empty state; `PartyMergePort` repoints `sales_orders.party_id` inside a merge transaction and is idempotent.
Exit: `npm test tests/sales/manifest.test.ts`.

#### P3.11 Gate G3
Deliver: sales gate suite including boundary tests.
Tests: double confirmation; Sales without Warehouse; party merge with Sales present; status matrix; report reconciliation.
Exit: `npm run gate:g3`.

Gate G3: all P3 packages merged; `npm run verify` and `npm run gate:g3` exit 0.

### Phase 4: Production

#### P4.1 Schema and BOM

**IDs:** PR-02

Deliver: BOM and lines, batches, materials, stage logs; one active BOM per product.
Files: `src/modules/production/schema.ts`, `src/modules/production/bom.ts`, `drizzle/production/0001_init.sql`, `tests/production/bom.test.ts`.
Tests: one active BOM enforced; replacing lines deactivates the old BOM; component quantity and scrap percent validated; no JSON columns.
Exit: `npm test tests/production/bom.test.ts`.

#### P4.2 Batch creation and stage pipeline

**IDs:** PR-01, PR-04

Deliver: batch from product and BOM, unique code, stage transitions with actor and time, no backward skip.
Files: `src/modules/production/batches.ts`, `src/modules/production/stages.ts`, `tests/production/stages.test.ts`.
Tests: code unique; allowed transitions; illegal transition 409; every transition logged.
Exit: `npm test tests/production/stages.test.ts`.

#### P4.3 Start reservation

**IDs:** PR-03

Deliver: start reserves planned quantities through `StockPort` in one transaction.
Files: `src/modules/production/start.ts`, `tests/production/start.test.ts`.
Tests: insufficient stock aborts and leaves the batch queued; success writes a reservation and stage log; retry is idempotent.
Exit: `npm test tests/production/start.test.ts`.

#### P4.4 Completion consume and receive

**IDs:** PR-05

Deliver: completion consumes materials and receives output in one transaction; double completion safe.
Files: `src/modules/production/complete.ts`, `tests/production/complete.test.ts`.
Tests: consume and receive commit together; second completion returns the stored result and moves stock once; output quantity positive.
Exit: `npm test tests/production/complete.test.ts`.

#### P4.5 Yield and stage board

**IDs:** PR-07, PR-08

Deliver: actual output, variance, stage list with buttons and overdue highlight.
Files: `src/modules/production/yield.ts`, `src/app/(app)/production/**`, `tests/production/yield.test.ts`.
Tests: variance equals actual minus target; overdue flag by due date; no drag behavior; stage board query groups by stage.
Exit: `npm test tests/production/yield.test.ts`.

#### P4.6 Production UI, manifest, card
Deliver: pages, manifest with a hard dependency on Warehouse, nav, card.
Files: `src/modules/production/manifest.ts`, `tests/production/manifest.test.ts`.
Tests: install without Warehouse is blocked with a clear message; nav and card appear only when installed; card shows active batches and overdue count.
Exit: `npm test tests/production/manifest.test.ts`.

#### P4.7 Gate G4
Deliver: production gate suite.
Tests: production without Warehouse blocked; double completion; partial reservation rollback; BOM uniqueness.
Exit: `npm run gate:g4`.

Gate G4: all P4 packages merged; `npm run verify` and `npm run gate:g4` exit 0.

### Phase 5: Content

#### P5.1 Schema, campaigns, posts

**IDs:** CT-01, CT-02

Deliver: campaigns, posts, targets, assets; draft without schedule allowed.
Files: `src/modules/content/schema.ts`, `src/modules/content/posts.ts`, `drizzle/content/0001_init.sql`, `tests/content/posts.test.ts`.
Tests: campaign links posts; post requires caption and platform; schedule optional for draft; media optional.
Exit: `npm test tests/content/posts.test.ts`.

#### P5.2 Calendar and approval

**IDs:** CT-03, CT-04

Deliver: month and week calendar in `Asia/Jakarta`, approval state machine with rejection note.
Files: `src/modules/content/calendar.ts`, `src/modules/content/approval.ts`, `src/app/(app)/content/**`, `tests/content/approval.test.ts`.
Tests: only approved posts can be scheduled; rejection requires a note; timezone rendering correct across a month boundary; calendar query returns posts by day.
Exit: `npm test tests/content/approval.test.ts`.

#### P5.3 Assets

**IDs:** CT-07

Deliver: asset upload through `FilePort`, tags, alt text, reuse, size limit.
Files: `src/modules/content/assets.ts`, `tests/content/assets.test.ts`.
Tests: oversize rejected; alt text stored; one asset reused by two posts; deleting an asset used by a post is restricted.
Exit: `npm test tests/content/assets.test.ts`.

#### P5.4 Scheduled reminders and duplicate

**IDs:** CT-10

Deliver: due-post reminder job through the scheduler; duplicate a post with hashtags.
Files: `src/modules/content/jobs.ts`, `src/modules/content/duplicate.ts`, `tests/content/jobs.test.ts`.
Tests: one reminder per due post; lease prevents a double send; duplicate copies caption, media, and hashtags, and never copies the published state.
Exit: `npm test tests/content/jobs.test.ts`.

#### P5.5 Content UI, manifest, card
Deliver: pages, manifest, nav, card.
Files: `src/modules/content/manifest.ts`, `tests/content/manifest.test.ts`.
Tests: manifest validates; card shows scheduled this week and drafts; publishing routes absent in the base.
Exit: `npm test tests/content/manifest.test.ts`.

#### P5.6 Gate G5
Deliver: content gate suite.
Tests: approval gate; timezone; duplicate; no publishing in the base.
Exit: `npm run gate:g5`.

Gate G5: all P5 packages merged; `npm run verify` and `npm run gate:g5` exit 0.

### Phase 6: CRM

#### P6.1 Schema, profiles, do-not-contact

**IDs:** CM-01, CM-11

Deliver: profiles, interactions, merge candidates, tasks; do-not-contact flag mirrored on `core_parties`.
Files: `src/modules/crm/schema.ts`, `src/modules/crm/profiles.ts`, `drizzle/crm/0001_init.sql`, `tests/crm/profiles.test.ts`.
Tests: profile created for a customer party; flag lives on the party and is readable here; no per-channel consent table.
Exit: `npm test tests/crm/profiles.test.ts`.

#### P6.2 Interactions

**IDs:** CM-02

Deliver: interaction log with source module and source id uniqueness.
Files: `src/modules/crm/interactions.ts`, `tests/crm/interactions.test.ts`.
Tests: same source id twice writes once; channel and direction validated; timeline ordering by time.
Exit: `npm test tests/crm/interactions.test.ts`.

#### P6.3 Pipeline and tasks

**IDs:** CM-04, CM-05

Deliver: fixed stages, manual move with reason, stage history, tasks and due alerts.
Files: `src/modules/crm/pipeline.ts`, `src/modules/crm/tasks.ts`, `tests/crm/tasks.test.ts`.
Tests: stage moves recorded; illegal stage rejected; due task sends one owner alert; task status transitions.
Exit: `npm test tests/crm/tasks.test.ts`.

#### P6.4 Filters

**IDs:** CM-06

Deliver: fixed filter fields compiled to a query.
Files: `src/modules/crm/filters.ts`, `tests/crm/filters.test.ts`.
Tests: stage, tag, last-order range, spend range combine with AND; unknown tag returns empty; no rule JSON accepted.
Exit: `npm test tests/crm/filters.test.ts`.

#### P6.5 Timeline and spend

**IDs:** CM-07, CM-08

Deliver: timeline merging orders, conversations, interactions; spend and order count on demand.
Files: `src/modules/crm/timeline.ts`, `tests/crm/timeline.test.ts`.
Tests: merged order by time; absent Sales omits orders; absent Chatbot omits conversations; spend equals paid totals from `OrderPort`; no cache table.
Exit: `npm test tests/crm/timeline.test.ts`.

#### P6.6 Merge detection and request

**IDs:** CM-03

Deliver: normalized-phone duplicate detection and a merge request that Core executes.
Files: `src/modules/crm/merge.ts`, `tests/crm/merge.test.ts`.
Tests: duplicate phone detected; request writes one candidate row; CRM never rewrites other modules' rows; after Core merge, CRM rows repoint through `PartyMergePort`.
Exit: `npm test tests/crm/merge.test.ts`.

#### P6.7 Contact import

**IDs:** CM-09

Deliver: CSV import with normalization, dry run, per-row errors, duplicate detection.
Files: `src/modules/crm/import.ts`, `tests/crm/import.test.ts`.
Tests: phone variants normalize; dry run writes nothing; one bad row blocks commit in strict mode; duplicate against existing party reported.
Exit: `npm test tests/crm/import.test.ts`.

#### P6.8 CRM UI, manifest, card
Deliver: pages, manifest, nav, card.
Files: `src/modules/crm/manifest.ts`, `src/app/(app)/crm/**`, `tests/crm/manifest.test.ts`.
Tests: manifest validates; card shows new leads, due tasks, repeat rate; no drag library; `PartyMergePort` repoints profiles, interactions, tasks, and merge candidates inside a merge transaction.
Exit: `npm test tests/crm/manifest.test.ts`.

#### P6.9 Gate G6
Deliver: CRM gate suite.
Tests: CRM without Sales; merge with Sales absent and present; spend reconciliation; filter boundaries; import boundaries.
Exit: `npm run gate:g6`.

Gate G6: all P6 packages merged; `npm run verify` and `npm run gate:g6` exit 0.

### Phase 7: Chatbot

#### P7.1 Schema, channel, webhook intake

**IDs:** CB-01

Deliver: channel record, webhook verification, normalized inbound event, provider message id idempotency.
Files: `src/modules/chatbot/schema.ts`, `src/modules/chatbot/channel.ts`, `src/app/api/v1/chatbot/**`, `tests/chatbot/intake.test.ts`.
Tests: duplicate provider message id stores once; bad signature rejected; unknown channel ignored with a logged error; conversation linked to a party created through `PartyPort`.
Exit: `npm test tests/chatbot/intake.test.ts`.

#### P7.2 Threads, messages, 24-hour window

**IDs:** CB-02, CB-03

Deliver: threads, messages in order, free-form inside window, template outside, blocked reason.
Files: `src/modules/chatbot/threads.ts`, `src/modules/chatbot/window.ts`, `tests/chatbot/window.test.ts`.
Tests: window boundary at 24 hours; blocked reply explains; template send allowed; reopening a resolved thread creates a new open state, not a new thread.
Exit: `npm test tests/chatbot/window.test.ts`.

#### P7.3 FAQ and canned replies

**IDs:** CB-04, CB-07

Deliver: FAQ patterns and variants, exact and fuzzy match, admin test, canned shortcuts.
Files: `src/modules/chatbot/faq.ts`, `src/modules/chatbot/canned.ts`, `tests/chatbot/faq.test.ts`.
Tests: exact variant wins; fuzzy match above threshold; inactive FAQ skipped; admin test returns the matched answer; shortcut expands.
Exit: `npm test tests/chatbot/faq.test.ts`.

#### P7.4 Answers from business data

**IDs:** CB-05

Deliver: order status, settings answers, optional stock answers, source named.
Files: `src/modules/chatbot/answers.ts`, `tests/chatbot/answers.test.ts`.
Tests: order question with Sales absent says lookup unavailable; with Sales present returns status; stock question without Warehouse says unavailable; stock question with Warehouse uses `LocationPort.default`; every answer names its source.
Exit: `npm test tests/chatbot/answers.test.ts`.

#### P7.5 Handoff, unknown capture, inbox counts

**IDs:** CB-06, CB-08, CB-11

Deliver: low-confidence handoff with one alert, unknown-question candidates, header counts.
Files: `src/modules/chatbot/handoff.ts`, `src/modules/chatbot/unknown.ts`, `tests/chatbot/handoff.test.ts`.
Tests: low confidence sets needs human and alerts once; unknown question increments a candidate; one click converts to FAQ; counts match queries; no SLA timer.
Exit: `npm test tests/chatbot/handoff.test.ts`.

#### P7.6 Rate limit and abuse

**IDs:** CB-12

Deliver: token bucket per conversation persisted in SQLite, block after repeated abuse, log.
Files: `src/modules/chatbot/ratelimit.ts`, `tests/chatbot/ratelimit.test.ts`.
Tests: bucket refills; over limit is blocked; block survives restart; block logged.
Exit: `npm test tests/chatbot/ratelimit.test.ts`.

#### P7.7 ConversationPort and UI, manifest, card
Deliver: port for CRM, inbox UI, manifest, nav, card.
Files: `src/modules/chatbot/ports/conversation.ts`, `src/modules/chatbot/manifest.ts`, `src/app/(app)/chatbot/**`, `tests/chatbot/port.test.ts`.
Tests: port returns transcript link and last message; absent Chatbot returns `unavailable` to CRM; inbox counts render; manifest validates.
Exit: `npm test tests/chatbot/port.test.ts`.

#### P7.8 Gate G7
Deliver: chatbot gate suite.
Tests: duplicate webhook; 24-hour window; handoff; degradation; rate limit; merge repoints conversations.
Exit: `npm run gate:g7`.

Gate G7: all P7 packages merged; `npm run verify` and `npm run gate:g7` exit 0.

### Phase 8: Add-ons

Each add-on package must prove: off means no route, no nav, no migration, base unchanged; on applies only its migrations and activates its routes.

#### P8.1 Full export add-on (CR-20)

**IDs:** CR-20

Deliver: zip export of database plus files through `ExportPort`.
Files: `src/core/export/zip.ts`, `scripts/license-issue.ts`, `tests/gates/addon-export.test.ts`.
Tests: off returns 404 and no export tables; on produces a zip with database and files; checksum manifest included.
Exit: `npm test tests/gates/addon-export.test.ts`.

#### P8.2 Returns and refunds (SL-09)

**IDs:** SL-09

Deliver: return lines, optional `StockPort.receive`, refund record, original order state preserved.
Files: `src/modules/sales/returns.ts`, `drizzle/sales/0002_returns.sql`, `tests/sales/returns.test.ts`.
Tests: off hides the route; on records a return with refund; stock return optional; order status unchanged; double submit idempotent.
Exit: `npm test tests/sales/returns.test.ts`.

#### P8.3 Payment gateway (SL-07)

**IDs:** SL-07

Deliver: `PaymentPort` charge, signed callback through Core, reconciliation, idempotency.
Files: `src/core/payments/*.ts`, `src/modules/sales/gateway.ts`, `drizzle/sales/0003_gateway.sql`, `tests/sales/gateway.test.ts`.
Tests: bad signature rejected; duplicate callback reconciles once; charge amount matches order; manual path still works when off.
Exit: `npm test tests/sales/gateway.test.ts`.

#### P8.4 Marketplace ingestion (SL-11)

**IDs:** SL-11

Deliver: normalized order from a Core adapter, dedupe by marketplace order id, reservation, channel tag.
Files: `src/core/marketplace/*.ts`, `src/modules/sales/marketplace.ts`, `drizzle/sales/0004_marketplace.sql`, `tests/sales/marketplace.test.ts`.
Tests: duplicate order id ingested once; stock reserved; unknown SKU reported per row; off means no endpoint.
Exit: `npm test tests/sales/marketplace.test.ts`.

#### P8.5 Publish and retry (CT-05, CT-06)

**IDs:** CT-05, CT-06

Deliver: Instagram, TikTok, Telegram publishing through Core adapters, provider id and URL stored, three retries then failed with alert.
Files: `src/core/social/*.ts`, `src/modules/content/publish.ts`, `drizzle/content/0002_publish.sql`, `tests/content/publish.test.ts`.
Tests: only approved posts publish; provider id stored; retry count and dead state; duplicate publish attempt idempotent; off means no publish button and no jobs.
Exit: `npm test tests/content/publish.test.ts`.

#### P8.6 AI captions and AI gateway enablement (CT-08, CR-14)

**IDs:** CT-08, CR-14 (activation)

Deliver: three drafts from a brief, always draft state, approval required; AI off by default.
Files: `src/modules/content/captions.ts`, `tests/content/captions.test.ts`.
Tests: disabled gateway returns typed error and the button is hidden; three drafts saved as draft; no auto-publish; usage logged.
Exit: `npm test tests/content/captions.test.ts`.

#### P8.7 LLM chatbot (CB-09)

**IDs:** CB-09

Deliver: retrieval over FAQ and business data, confidence threshold, fallback to handoff, no invented order data.
Files: `src/modules/chatbot/llm.ts`, `drizzle/chatbot/0002_llm.sql`, `tests/chatbot/llm.test.ts`.
Tests: low confidence hands off; order facts come only from ports; disabled means rules only; prompt cannot access tables directly.
Exit: `npm test tests/chatbot/llm.test.ts`.

#### P8.8 Broadcast (CM-10)

**IDs:** CM-10

Deliver: filtered broadcast with opt-out, window-aware templates, per-recipient status.
Files: `src/modules/crm/broadcast.ts`, `drizzle/crm/0002_broadcast.sql`, `tests/crm/broadcast.test.ts`.
Tests: off hides the route and the job; on excludes do-not-contact and sends templates outside the window; per-recipient result stored; a failed recipient does not abort the batch.
Exit: `npm test tests/crm/broadcast.test.ts`.

#### P8.9 Batch costing (PR-06)

**IDs:** PR-06

Deliver: immutable batch cost at completion, add-on gated.
Files: `src/modules/production/costing.ts`, `drizzle/production/0002_costing.sql`, `tests/production/costing.test.ts`.
Tests: off leaves the cost column absent and the base flow unchanged; on stores consumed quantity times HPP at completion; a later HPP change does not rewrite the stored cost.
Exit: `npm test tests/production/costing.test.ts`.

#### P8.10 Gate G8
Deliver: add-on gate suite across all add-ons.
Tests: every add-on off by default; on applies its migrations only; off leaves base gates green; licensing an add-on does not enable a LATER feature.
Exit: `npm run gate:g8`.

Gate G8: all P8 packages merged; `npm run verify` and `npm run gate:g8` exit 0.

### Phase 9: Release readiness

#### P9.1 Container and Compose
Deliver: multi-stage Dockerfile, non-root uid 10001, Compose with app and Caddy, volume mounts, health check.
Files: `Dockerfile`, `docker-compose.yml`, `Caddyfile`, `.dockerignore`.
Tests: image builds; container runs as non-root; health check passes; `caddy validate` accepts the Caddyfile and proxies to the app; database and files persist across restart.
Exit: `docker compose up -d --build` then `curl -fsS localhost:3000/api/health`.

#### P9.2 Install, upgrade, restore runbook
Deliver: the operator runbook and scripts for a clean install, a licensed upgrade, and a restore.
Files: `docs/runbook.md`, `scripts/install.sh`, `scripts/upgrade.sh`.
Tests: fresh install on an empty volume reaches health and login; upgrade with a new license applies migrations; restore from backup passes health.
Exit: `bash scripts/install.sh --dry-run` and the restore drill in a temp volume.

#### P9.3 Security review
Deliver: a written review with findings fixed or accepted.
Files: `docs/security-review.md`, fixes in kernel auth, license, webhooks, credentials.
Tests: permission matrix on every route; no secret in logs or API responses; webhook HMAC verified; session fixation and CSRF checks on state-changing routes; rate limits on login and webhooks.
Exit: review checklist signed; `npm run verify`.

#### P9.4 Performance smoke
Deliver: a load profile and a report at the documented target size.
Files: `scripts/load.ts`, `docs/performance.md`.
Tests: 50 users, 10k products, 50k orders, 100k movements; at 10 concurrent users, list endpoints p95 below 300 ms and order confirm p95 below 800 ms; no `SQLITE_BUSY` errors; backup under load completes.
Exit: report with the measured numbers and the command used; zero failed requests.

#### P9.5 Pilot dry run on a clean host
Deliver: one end-to-end install of Core plus Warehouse, Sales, CRM, and Chatbot, with a scripted business day.
Files: `docs/pilot.md`.
Tests: onboarding, product import, opening stock, order, payment, invoice, low-stock alert, customer import, timeline, WhatsApp mock conversation, handoff, backup, restore.
Exit: script completes; screenshots stored; findings filed as issues.

#### P9.6 Docs-to-code consistency audit
Deliver: a mechanical diff between the spec and the code.
Files: `scripts/audit-docs.ts`, `docs/superpowers/plans/audit-final.md`.
Tests: every event name in code exists in `docs/02-integrations.md`; every port matches its signature; every table exists in the owner module; feature IDs in code are in the MVP set; no LATER ID appears.
Exit: `npm run audit:docs` exits 0.

#### P9.7 Gate G9 and handoff
Deliver: the release note and the handoff pack.
Files: `docs/release-notes.md`, `docs/superpowers/plans/gates/g9.md`.
Tests: all gates G0 to G8 recorded; release checklist complete; open issues listed.
Exit: `npm run verify`; all gate scripts; clean host install.

Gate G9: all phases merged; every gate green on a clean host; audit clean; handoff pack complete.

## 5. Verification ladder

| Level | Runs | Pass means |
|---|---|---|
| Package | `npm test <file>`, `npm run typecheck` | Named tests pass, no type errors |
| Integration | `npm test`, `npm run build` | Whole suite and build pass on the branch |
| Phase gate | `npm run verify`, `npm run gate:g<N>` | Phase acceptance and boundary tests pass |
| Release | Clean host runbook, backup and restore drill, load smoke, docs audit | Repeatable install and documented evidence |

Layout claims are not settled by a vision model. Overflow, clipping, and geometry are asserted with Playwright bounding-box and `scrollWidth` checks, which are deterministic and fail the build. Vision answers only the question a human would ask: does this look wrong, and where.

Boundary tests from `docs/03-non-goals.md` are assigned: G1 runs null adapters and event-handler rules; G2 adds stock and location boundaries; G3 adds double confirmation and Sales without Warehouse; G4 adds Production without Warehouse; G6 adds CRM without Sales and party merge both ways; G7 adds Chatbot without Sales and without Warehouse; G8 adds add-on gating. The cross-module import rule is enforced by `scripts/check-boundaries.ts` in `npm run verify` from P0.2, not by review alone.

Every package test that implements a feature names its ID in the test title, for example `WH-06 reserve reduces available not on hand`.

## 6. Risks and mitigations

| Risk | Signal | Response |
|---|---|---|
| Baseline commit unavailable | P0.1 cannot clone | Stop and ask; do not scaffold silently |
| Next 15 and better-sqlite3 build drift | P0.2 install or build fails | Pin versions from the lockfile; verify on the Node 22 image before P1.1 |
| SQLite writer contention | `SQLITE_BUSY` in gates | One connection, `busy_timeout`, short transactions; no long awaits inside `withTx` |
| Null adapter regressions | Consumer crashes at a gate | Contract tests per consumer; the gate runs the missing-provider scenarios |
| License testing blocks development | Boot refuses locally | Test keypair fixtures and a documented root-only bypass; production license required at P9.2 |
| Provider approvals late | WhatsApp live test blocked | Build and test against a fake adapter; live verification is a P9.5 task |
| AI provider variability | Non-deterministic output | AI is off by default; tests use a fake adapter; no AI in the base path |
| Merge conflicts in shared files | Two builders edit the registry or package.json | Registry is generated and orchestrator-owned; shared files are never in a builder's Files list |
| Scope creep into LATER | A task mentions a LATER feature | Reject at review; the audit in P9.6 fails the build |
| Free-pool throughput collapse | Builds stall, 429 from Polygate | Batch requests, one package per builder, no concurrent retries; if every lane model is limited, stop and ask rather than reroute to another provider |

## 7. Plan artifacts

| Artifact | Path | Author |
|---|---|---|
| This orchestration plan | `docs/superpowers/plans/2026-12-09-taktis-mvp-orchestration.md` | Planner |
| Core implementation plan | `docs/superpowers/plans/2026-12-09-taktis-core.md` | Planner, P0.7 |
| Warehouse implementation plan | `docs/superpowers/plans/2026-12-09-taktis-warehouse.md` | Planner, P0.7 |
| Later phase plans | `docs/superpowers/plans/<date>-taktis-<phase>.md`, authored at the gate before the phase starts | Planner |
| State | `docs/superpowers/plans/taktis-mvp-state.json` | Orchestrator |
| Gate reports | `docs/superpowers/plans/gates/g<N>.md` | Orchestrator |
| Baseline audit | `docs/superpowers/plans/baseline.md` | Verifier |

A later phase plan is authored at the previous gate, not now, because its interfaces depend on verified code. The package list in section 4 is the contract the plan must expand, not replace.

## 8. Immediate first actions

1. Run P0.1 and record the baseline. Stop if the commit is unavailable.
2. Run P0.2 to P0.6 in the kernel lane.
3. Dispatch P0.7 to the planner, review, and freeze.
4. Start P1.1 only after G0 passes.
5. After G1, start lanes W, S (schema and UI only), C, M, and B; hold P3.3 and P3.4 until P2.4 merges.
