# Modra Brand Kit & Guidelines (v1.0)

**Modra** (*by TAKTIS*) is a standalone, self-hosted modular business operations and automation platform built for Indonesian UMKM and solopreneurs.

- **Personality:** Practical · Sturdy · Familiar · Fast · Easy
- **Symbol:** `2I — Clasp-Bridge M` (twin grounded support pillars + 45° interlocking central seam)
- **Endorsed Lockup:** Option A — Baseline-aligned horizontal lockup locked within the symbol's `y=44..212` optical envelope.

## Color Tokens

| Token | HEX | RGB | Contrast / Role |
| --- | --- | --- | --- |
| `--modra-petrol` | `#0F4C5C` | `15, 76, 92` | 9.52:1 AAA on White — Primary mark, wordmark, CTAs |
| `--modra-amber` | `#F59E0B` | `245, 158, 11` | 7.52:1 AAA with Deep Harbor — Right clasp half, active accents |
| `--modra-amber-ink` | `#B45309` | `180, 83, 9` | 5.38:1 AA on White — Small accent text & links |
| `--modra-harbor` | `#08242C` | `8, 36, 44` | Dark-mode canvas & reversed surfaces |
| `--modra-petrol` (dark) | `#2DD4BF` | `45, 212, 191` | Reversed left pillar on Deep Harbor |
| `--bg-canvas` | `#F8FAFC` | `248, 250, 252` | Light Swiss Blueprint canvas |

## Typography (Sturdy & Familiar Stack)

Self-hosted at build time via `next/font/google`:

- **Display / Headings:** `Figtree` (`700`, `800`) — `-0.025em` tracking for H1, title case, no trailing periods.
- **UI / Body / Tables:** `Public Sans` (`400`, `500`, `600`) — `tabular-nums` right-aligned for currency & stock; mobile inputs `>= 16px`.
- **Codes / SKUs / CLI:** `Source Code Pro` (`500`, `600`, `700`) — `+0.03em` tracking; strictly for module IDs (`01`–`07`), SKUs, API keys, and logs.

## Brand Assets

- `public/brand/modra-symbol-color.svg` — Primary two-tone symbol (`256×256`)
- `public/brand/modra-symbol-mono.svg` — Single-ink monochrome symbol (`256×256`)
- `public/brand/modra-symbol-reversed.svg` — Dark-mode reversed symbol (`256×256`)
- `public/brand/modra-favicon-32.svg` & `src/app/icon.svg` — Pixel-snapped optical cut (`32×32`)
- `public/brand/modra-lockup-horizontal.svg` — Standalone horizontal lockup (`826×256`)
- `public/brand/modra-lockup-endorsed.svg` — Option A baseline-aligned `Modra by TAKTIS` lockup (`760×256`)
- `public/brand/modra-lockup-stacked.svg` — Vertical splash/card lockup (`580×372`)
- `src/styles/modra-tokens.css` — CSS custom properties for light & dark themes
