# LedgerBull web

The LedgerBull website: an overview page, the API docs (`/docs`) and a help center (`/help`).
Next.js (App Router) + TypeScript + Tailwind CSS v4.

## Run it

```bash
npm ci
npm run dev      # http://localhost:3000
npm run build    # production build
npm run lint
```

## Theme

All design tokens live in one place, `src/app/globals.css` (`:root`): colors, spacing, radii,
shadows and motion. Change a token there and the whole site follows.

| Token | Value | Use |
|-------|-------|-----|
| `--lb-canvas` | `#FBF7F0` | Page background (warm cream) |
| `--lb-surface` | `#FFFDF9` | Cards |
| `--lb-ink` | `#1E2430` | Text (14.6:1 on canvas) |
| `--lb-ink-muted` | `#545B68` | Secondary text (6.4:1) |
| `--lb-primary` | `#1D4F9C` | Harbor Blue: buttons, links (7.4:1; white on it 7.9:1) |
| `--lb-accent` | `#F0795A` | Sunrise Coral: rules, bars, fills only (never as text) |
| `--lb-up` / `--lb-down` | `#13774A` / `#B23A2E` | Market up / down (5.2:1 / 5.6:1) |

Fonts: Bricolage Grotesque (headings), Instrument Sans (UI), JetBrains Mono (prices, ids, code).

Signature details:
- **Ledger double rule** (`.ledger-rule`): the coral double underline accountants draw under a final total; marks key words and the current page.
- **Ink-stamp buttons** (`.btn`): a hard offset shadow the button presses into on click.
- **Depth meter** (`DepthMeter`): five order-book bars as the live status indicator.

Accessibility: WCAG AA contrast on all text, one visible keyboard focus ring, 44 px touch targets,
skip link, native `<details>` for the FAQ, and animations turn off with `prefers-reduced-motion`.
