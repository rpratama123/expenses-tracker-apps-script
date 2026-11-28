---
name: expense-ui
description: Design rules for the expense tracker's web UI (Ionic on Apps Script). Use for ANY change under src/ui/ or to the dashboard, forms, lists, charts or styles. Not for server-side .js files.
---

# Expense tracker UI rules

Source of truth: `docs/PROJECT_PLAN.md`, sections "Build spec: screens" (what each screen contains) and "Build spec: UI with Ionic and design rules" (copied below). If they disagree with this file, the plan wins; update this file to match.

Before finishing any UI task: run `npm run screenshots`, open every image in `dev/screenshots/`, check it against the screenshot checklist below, and fix what fails.

The UI is built from Ionic components with as little custom CSS as possible; the agent's job is to compose them, not to invent a visual style.

**Setup**

- Load `@ionic/core` (ESM + `css/ionic.bundle.css`) and `ionicons` from jsDelivr with the exact version in the URL, never the unversioned URLs from Ionic's docs. Keep all CDN versions in one place in `Index.html`.
- Let Ionic pick its mode (iOS styling on iPhone, Material on Android and desktop). Dark mode uses Ionic's system-following dark palette (`css/palettes/dark.system.css`).
- Use `ion-tabs` with inline `ion-tab` content and switch screens in JavaScript. Do not use `ion-router` or URL routing: the page runs inside Google's sandboxed iframe and cannot own the URL.
- Custom CSS lives only in `Styles.html` and only sets Ionic CSS variables and a few layout rules. No inline styles.

**Which Ionic component for each element**

| Element | Ionic component |
| --- | --- |
| App shell, phone | `ion-app`, `ion-tabs`, `ion-tab-bar` at the bottom, `ion-badge` on Review |
| App shell, desktop ≥ 900 px | `ion-split-pane` with `ion-menu` as the sidebar |
| Add button | centre `ion-tab-button` styled as the primary action |
| Add / Edit form | `ion-modal` as a bottom sheet (breakpoints 0 and 0.92) on phones; full-height side modal on desktop |
| Amount, merchant | `ion-input` with `label-placement="stacked"`; amount uses `inputmode="decimal"` |
| Description | `ion-textarea` with `auto-grow` |
| Currency, bank | `ion-select` (action-sheet interface on phones, popover on desktop) |
| Payment method | `ion-segment` with scrollable buttons |
| Category | `ion-chip` grid, selected chip uses the primary color |
| Date and time | `ion-datetime-button` opening `ion-datetime` in a modal |
| Remember category | `ion-checkbox` |
| Lists | `ion-list`, sticky `ion-item-divider` per day with the day total, `ion-item-sliding` for swipe-to-edit or delete, `ion-infinite-scroll` for more |
| Search and filters | `ion-searchbar`; filters in a sheet `ion-modal`; active filters as removable `ion-chip` |
| Refresh | `ion-refresher` (pull to refresh) |
| Feedback | `ion-toast` for "Saved" with Undo; `ion-alert` for delete confirm and the duplicate warning; `ion-skeleton-text` while loading |
| Icons | Ionicons only |

**Visual rules**

- One accent color: Ionic `--ion-color-primary` set to deep teal `#0F766E` (with its shade, tint and contrast values). Everything else uses Ionic's neutral steps. Red (`danger`) only for destructive actions and errors, never for showing spending.
- Category colors: one fixed palette of 8 muted colors in `Styles.html`, assigned by category order; `other` is always grey. Charts and chips use the same colors.
- Type: Ionic's default system fonts (San Francisco on iPhone, Roboto on Android). At most 3 text sizes and 2 weights per screen. Amounts use `font-variant-numeric: tabular-nums` and are right-aligned in lists.
- Numbers and dates via `Intl`: `Intl.NumberFormat('id-ID', {style: 'currency', currency, maximumFractionDigits: 0})` gives "Rp 25.000"; chart axes use short form ("1,2 jt"). Day headers read "Today", "Yesterday", then "Mon, 24 Nov".
- Spacing on an 8 px scale (4, 8, 16, 24, 32). Desktop content max 1100 px wide. Summary cards sit 2 × 2 on phones, 4 in a row on desktop.
- Charts (Chart.js): colors read from the same CSS variables at runtime so dark mode works; horizontal bars for categories, vertical bars for the trend; no pie, donut, 3D, gradients or animation longer than 200 ms; light grid lines; legend only with more than one series; tooltips formatted as Rupiah. Each chart has a one-line text summary for screen readers.
- Every screen has four states: loading (skeleton), empty (one sentence plus the action, e.g. "No expenses this month. Add one"), error (plain message plus Retry), and loaded. Show the time of the last refresh.
- Copy: sentence case, short, no exclamation marks, no emoji. All strings in one `Strings.html` object.

**Banned, because they make an app look AI-generated**: emoji as icons; gradients, glassmorphism and glow; purple or rainbow palettes; heavy custom shadows; cards inside cards; centred paragraphs; placeholder text used as a label; more than one primary button per screen; invented sample data, testimonials or marketing copy in the shipped app; decorative hero headers on app screens; custom fonts from Google Fonts.

**Screenshot loop**

- `dev/mock.js` replaces `google.script.run` with sample data (about 300 invented expenses over 3 months, plus empty and error modes). `dev/preview.mjs` inlines the `include()` files so `src/ui` opens as one HTML file outside Apps Script.
- `npm run screenshots` (Playwright) captures every screen at 390 × 844 and 1280 × 800, in light and dark mode, in the loaded, empty and error states, into `dev/screenshots/` (git-ignored).
- After any UI change, Codex runs it, opens the images, checks them against this list and fixes what fails before finishing the task: text cut off or overlapping; anything wider than the screen at 390 px; tap targets under 44 px; colors outside the accent, neutrals and category palette; amounts not right-aligned; a state missing; dark mode with unreadable text.
