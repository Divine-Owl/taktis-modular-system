# TAKTIS Modular System: Architecture and Module Feature Research

Status: research and design deliverable. No application code was changed.
Date: 2026-12-09
Scope: six business modules plus TAKTIS Core, one self-hosted deployment per client, Core mandatory.
Source of truth for current state: `github.com/Divine-Owl/taktis-modular-system` at commit `c2f2fc1`, reviewed in full (1,597 lines of TypeScript plus one standalone HTML demo).

## What this document set answers

1. Which architecture fits a self-hosted, modular, per-client deployment.
2. Which features belong to which module, with exactly one owner per feature and no overlaps.
3. How modules integrate with each other and with external services.
4. Which features each module must **not** implement, to keep the boundaries intact.
5. Which stack each module uses and what the module contract looks like.

## Reading order

| File | Contents |
|---|---|
| `docs/00-architecture.md` | Architecture options, chosen model, kernel, ports and adapters, runtime topology, module contract |
| `docs/01-feature-ownership.md` | Unified feature table for six business modules plus Core, ownership test, collision resolutions |
| `docs/02-integrations.md` | Unified integration matrix, internal ports, event catalog, external API contracts, webhook security |
| `docs/03-non-goals.md` | Unified anti-overlap table, tempting duplicates and their resolution, system-wide anti-goals |
| `docs/04-decisions.md` | Decision records with rationale and rejected alternatives |
| `docs/05-scope-truncation.md` | What to simplify, what becomes an add-on, what stays later, with the MVP feature count |
| `docs/modules/01-warehouse.md` | Warehouse and Stock: features, tables, stack, integration points, non-goals |
| `docs/modules/02-production.md` | Production and Assembly |
| `docs/modules/03-core.md` | TAKTIS Core: kernel, shell, integrations, scheduler |
| `docs/modules/04-sales.md` | Sales and Orders |
| `docs/modules/05-content.md` | Content Automation |
| `docs/modules/06-crm.md` | CRM and Database |
| `docs/modules/07-chatbot.md` | AI Chatbot and Service |
| `docs/pitch/taktis-proposal.html` | Interactive pitch deck, 24 slides, presented in the browser |
| `docs/pitch/taktis-proposal.pdf` | Static print of the same deck, 24 pages at 1440×810 pt (1920×1080 at 96 dpi) |

## Brand module numbering

The public brand kit numbers 03 as Web & API Integration and uses the Core illustration for it. This document set and the deck both use 03 for TAKTIS Core, because Core is the required kernel that holds the API and webhook contract (CR-12, CR-18). The six business modules are 01, 02, 04, 05, 06, 07; 03 is Core, included in every install.

Verdict labels are the same in the research docs and the deck: KEEP / SIMPLIFY / ADD-ON / LATER. SIMPLIFY does not mean removed: it means a narrower build (fewer fields, fewer states, or fewer integrations) that still runs the workflow end to end. ADD-ON is priced and available now. LATER is not built in this release and can be sold later. The full glossary is in `docs/05-scope-truncation.md` §8.1 and on slide 09.

## Presenting the deck

Open `docs/pitch/taktis-proposal.html` in a browser. It runs as a presentation, not a scrolling page: one 1920×1080 slide at a time, scaled to the window, no scrollbars.

| Input | Action |
|---|---|
| `→`, `Space`, `PageDown` | Next slide |
| `←`, `PageUp` | Previous slide |
| `O` | Slide overview, click any slide to jump |
| `F` | Fullscreen |
| `R` | Replay the build on the current slide |
| `Home` / `End` | First / last slide |
| `1`–`9` | Jump to slide |
| `?` | Controls overlay |
| `Esc` | Close overlay |
| mouse wheel, swipe, click right/left of centre | Navigate |

Slides build in on first view and are instant on return. Every appendix feature table has clickable verdict chips that dim the rows that do not match. `#12` in the URL opens slide 12 directly.

Pages 1-17 are the argument; pages 18-24 are the feature inventory, one page per module, listing all 92 features with their verdict and the scope of the base release.

## Rebuilding the PDF

The PDF is the static print of the same file. `?print=1` disables the build animations so every slide prints at full opacity.

```
"$CHROME" --headless=new --no-sandbox --no-pdf-header-footer \
  --print-to-pdf=docs/pitch/taktis-proposal.pdf \
  "file://$PWD/docs/pitch/taktis-proposal.html?print=1"
```

`$CHROME` is any Chromium or Chrome binary. On this machine the Flatpak Chromium and the Playwright Chromium both work; `chrome` is not on `PATH`. Headless mode prints 1440×810 pt pages because the deck declares a 1920×1080 CSS page at 96 dpi.

Fonts and vectors are local under `docs/pitch/assets/`, so the deck renders offline. Prices in the deck are indicative and marked as such.

## The one rule everything else follows

A feature belongs to exactly one module. That module owns the tables the feature writes, is the only writer, and exposes reads through a port. Other modules consume it by ID and by event. No module copies another module's master data as text.

Corollary: TAKTIS Core owns identity, catalog, parties and party merge, money, transport, scheduling, audit, storage, licensing, and module installation. Every other module depends on Core. Core does not compute module KPIs. Warehouse owns stock locations; the base installs one default location.

Integration is required. Overlap is forbidden. The difference: integration reads another module's data through a port or reacts to an event, while overlap builds a second copy of the feature, the table, or the master data.

## Feature count

| Module | Feature IDs | Count |
|---|---|---|
| 03 TAKTIS Core | CR-01 to CR-20 | 20 |
| 01 Warehouse and Stock | WH-01 to WH-12 | 12 |
| 02 Production and Assembly | PR-01 to PR-11 | 11 |
| 04 Sales and Orders | SL-01 to SL-14 | 14 |
| 05 Content Automation | CT-01 to CT-12 | 12 |
| 06 CRM and Database | CM-01 to CM-11 | 11 |
| 07 Chatbot and Service | CB-01 to CB-12 | 12 |
| **Total** | | **92** |

MVP scope after truncation: 72 of 92 features, with 34 of them reduced. Eleven are priced add-ons, nine are later add-ons. See `docs/05-scope-truncation.md`.

## Current-state findings that shaped this design

These are observed, not assumed:

- `npx tsc --noEmit` fails at `src/modules/sales/service.ts:57` (`grossTotal` missing from the emitted event).
- `npx next build` fails on the same error, so the Docker image cannot be produced.
- No migration files, no `drizzle.config`, no bootstrap command. Module tables are never created.
- No authentication, no session handling, no RBAC. `core_users` and `SESSION_SECRET` are unused.
- No mutation path: no forms, no server actions, no API routes except `/api/health`. Every module page is read-only.
- `TAKTIS_MODULES` only toggles nav and event registration. All module code ships to every client regardless of purchase.
- Cross-module data is copied strings (`productName`, `unitHpp`, `outputSku`) rather than foreign keys.
- Sales emits its event after the transaction, in memory. A crash loses stock deduction and CRM updates silently.

The design below fixes the ownership model those findings expose. Fixing the build, migrations, auth, and write paths is implementation work and is out of scope for this deliverable.

## Assumptions

- One deployment per client (single tenant). `core_businesses` becomes a settings singleton.
- SQLite in WAL mode on local disk is sufficient for the target client size (one to fifty users).
- Indonesian language UI, IDR currency, Asia/Jakarta timezone.
- The six business modules are sold individually or in vertical bundles; Core is always installed.
- External providers named in `docs/02-integrations.md` are options, not commitments. Each is behind an adapter interface so a client can run without it.
