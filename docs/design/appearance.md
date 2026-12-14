# Appearance: light mode, palettes, and a theme system — design + handoff

**Status:** 2026-09-02 — implemented (all commits from §7). Verified across all 6 palette × mode combinations on the live server: Login, Chat (code block, path chip, tool cards, selects), Today (both a named theme and a model-made palette), the briefing dialog, Terminal (★ claude tab, "Keep the terminal dark" recolouring live), Config/Settings, System mode, no flash on reload. Two contrast values were adjusted from the tables below during implementation — see the inline comments on `--highlight` in `index.css`.
**Scope:** `web/` only. No server changes, no DB changes, no restart needed to ship.
**Read first:** `CLAUDE.md` (style rules), the motion tokens and cursor rules in `web/src/index.css`, `docs/DEVELOPMENT.md` "Web layout".

---

## 1. Why

The console has exactly one look: a hardcoded dark "paper & ink" palette. There is no light mode, no way to choose anything, and three places bypass the token system entirely (terminal colours, code-block colours, briefing washes). The verdict from use: it looks boring. The ask: theme and design options, a neat professional result, and a light mode.

What "boring" means concretely, from the code:

| Where | Today | Problem |
|---|---|---|
| `web/index.html` | `<html class="dark">`, `<meta name="color-scheme" content="dark">`, `theme-color #121714` | Theme is baked into markup. Native controls, scrollbars and the iOS status bar can only ever be dark. |
| `web/src/index.css` `:root` | One set of HSL tokens, `color-scheme: dark` | No second theme, no second palette. Every component correctly uses tokens, so the *plumbing* for theming exists; only the values do not. |
| `web/src/components/TerminalView.tsx:90, :302` | xterm theme and wrapper are hex literals (`#121714`, `#e6ddd0`, …) | Terminal cannot follow a theme. Only hardcoded colours in the whole frontend. |
| `web/src/main.tsx` | `import 'highlight.js/styles/github-dark.css'` | Code blocks are dark-only; on a light page they would be a black slab. |
| `index.css` `[data-brief=…]`, `BriefArt.tsx briefStyle()` | Washes at 15% lightness, ink at 70% — tuned for a dark page | On a light page the briefing header becomes a dark blob with pale text. |

Everything else (shadcn primitives, Sidebar, ChatView, Message, ConfigCenter, Settings, Login, Toasts) is already token-only. Zero `dark:` variants exist in `web/src`. This is a values-and-switching job, not a rewrite.

## 2. What we are building

Two user-facing choices, one quick toggle, and three subsystems brought onto the token system.

- **Mode:** `system` · `light` · `dark`.
- **Palette:** three curated looks, each designed in both modes:
  - **Paper & ink** — the current identity. Green-tinged near-black with cream ink (dark); cream paper with green-black ink (light). The default at the time; Aurora is the default now.
  - **Graphite** — neutral cool slate, steel-blue primary, amber highlight. The "professional, gets out of the way" option.
  - **Harbor** — deep navy (dark) / airy blue-white (light), marine-blue primary, coral highlight.
- **Quick toggle:** sun/moon button in the header, next to the connection dot.
- **Settings › Appearance card:** mode segmented control, palette tiles with live swatches, and one switch: *Keep the terminal dark*.
- **Follow-the-theme:** terminal, code blocks, and briefing art/washes all switch with the theme.

Persistence is per browser (`localStorage`), like `cc.briefing.seen`. Nothing goes to the server: appearance is a device preference, and the phone may legitimately differ from the desk.

**Out of scope (later, separate doc):** custom colour picker, per-chat themes, font-size / density controls, a high-contrast palette.

## 3. Decisions already made

1. **Default stays exactly as today** — `mode: dark`, `palette: paper`. An existing user sees no change until they choose. Flip to `system` later if wanted; it is one constant.
2. **Attributes, not classes, carry the theme:** `<html data-theme="light|dark" data-palette="paper|graphite|harbor">`. `class="dark"` is still toggled for compatibility with anything shadcn-shaped that may arrive later, but nothing may depend on it.
3. **No `dark:` Tailwind variants, ever.** Components keep using semantic tokens only (`bg-background`, `text-muted-foreground`, …). The theme changes token *values*; components do not know which theme is on. This rule goes into `CLAUDE.md`.
4. **Pre-paint script in `index.html`** sets the attributes before the stylesheet loads. No flash of the wrong theme on reload, including on the Login screen, which renders before any React hook runs.
5. **Terminal follows the theme by default,** with an opt-out switch, because many people want a dark terminal inside a light UI. Code blocks always follow the theme (a black slab in a light chat is the one thing nobody wants).
6. **Palette tiles preview themselves** by setting `data-palette` on the tile element, so the swatches are the real tokens, in the currently selected mode. No duplicated colour tables in TSX.

## 4. User stories

Priorities: **P0** ship-blocking · **P1** changes the daily feel · **P2** nice-to-have.
Each story: what → acceptance criteria (AC).

**US-1 (P0) Light mode.** As a user, I can switch the console to a light theme so it is comfortable in a bright room and looks like a professional tool, not a hacker terminal.
AC: with `data-theme="light"`, every view (Login, Chat with a code block and a tool card, Today, Terminal, Config, Browser, Settings, the New-session and Briefing dialogs, toasts, tooltips, selects and dropdowns) is legible with no dark-on-dark or light-on-light text; every text/background pair used for body copy meets 4.5:1 and every muted label meets 3:1; no element keeps a dark background that was not designed to (the terminal, when *Keep the terminal dark* is on, is the only permitted exception).

**US-2 (P0) System mode.** As a user whose OS switches themes at sunset, I can pick *System* and the console follows without a reload.
AC: `mode: system` resolves from `prefers-color-scheme` on load and re-resolves live on the `change` event of the media query; toggling the OS theme updates the page within one frame; the header quick toggle sets an explicit mode (leaving *System*) and the Settings card reflects that.

**US-3 (P0) No flash on load.** As a user on the light theme, reloading never shows a dark frame first, and vice versa.
AC: attributes are applied by an inline script in `<head>` before the CSS `<link>`; cold load, hard reload and the Login screen all paint in the saved theme; `localStorage` unavailable or corrupt falls back to the default silently.

**US-4 (P0) Persistence.** My choice survives reloads and restarts on this browser.
AC: `localStorage['cc.appearance']` holds `{ "mode", "palette", "terminalDark" }`; a fresh browser gets the default; a server redeploy does not reset it (it is client-side only).

**US-5 (P1) Palette choice.** I can pick one of three palettes, each designed for both light and dark, so the console can look neutral-professional (Graphite), nautical (Harbor), or keep its editorial paper-and-ink identity.
AC: `data-palette` swaps every token; all three palettes pass US-1's contrast bar in both modes; primary buttons, the connection dot, active tab, links, `highlight` inline code, destructive buttons and focus rings are visibly distinct from each other in every palette.

**US-6 (P1) Settings › Appearance card.** I can see and change mode and palette from Settings, with a preview.
AC: new `AppearanceCard` at the top of `SettingsPage`; a three-way segmented control (System / Light / Dark, Phosphor `Desktop` / `Sun` / `Moon`) using `aria-pressed`; three palette tiles in a grid (3 columns from `sm:`, 1 below), each with the palette name, a one-line blurb, and four real-token swatches (background, card, primary, highlight); selected tile carries `ring-2 ring-ring`; a Switch *Keep the terminal dark*; all controls keyboard-operable with visible focus; changes apply instantly with no Save button; card description says "Saved in this browser."

**US-7 (P1) Header quick toggle.** I can flip light/dark from anywhere in one click.
AC: icon button (`size="icon-sm"`, `variant="ghost"`) left of the gear in `App.tsx`; shows `Moon` in light mode and `Sun` in dark; tooltip "Switch to dark theme" / "Switch to light theme"; `aria-label` matches; 40px hit target on coarse pointers like its neighbours (`touch:size-10`); the icon crossfades within `--motion-fast`; sets an explicit mode.

**US-8 (P1) Terminal follows the theme.** The Terminal tab (including the ★ claude tmux tab) uses the theme's terminal colours, unless I asked to keep it dark.
AC: no hex literals left in `TerminalView.tsx`; xterm reads `--term-bg / --term-fg / --term-cursor / --term-selection` from computed styles at mount and re-applies on appearance change via `term.options.theme = …` (existing terminals recolour without reopening the PTY); the wrapper uses `bg-terminal`; with *Keep the terminal dark* on, the terminal uses the palette's **dark** terminal tokens while the chrome around it stays light.

**US-9 (P1) Code blocks follow the theme.** Fenced code in chat, file preview and the Config editor is readable in both modes.
AC: `github-dark` in dark and `github` in light, swapped at runtime; the `.hljs` element has no background of its own (the `.md pre` token background shows through) so code blocks look like the rest of the card; switching theme recolours existing rendered blocks without re-rendering markdown.

**US-10 (P1) Briefing follows the theme.** The Today header, the briefing dialog and the palette chips in Briefing settings read correctly on a light page.
AC: every named `[data-brief]` theme has light-mode wash and ink values; model-made palettes (`briefStyle`) derive light-mode lightness values (wash ≈ 92%, ink ≈ 32%, accent ≈ 45%) when the resolved theme is light; `BriefArt` drawings keep visible contrast against the wash in both modes; nothing in the briefing reads as a dark slab on the light page.

**US-11 (P2) Native chrome matches.** Scrollbars, form controls, selection colour, the PWA status bar and the browser UI colour follow the theme.
AC: `color-scheme` is set per resolved theme via CSS on `:root[data-theme]`; `<meta name="theme-color">` is updated from the computed body background after every apply; the `apple-mobile-web-app-status-bar-style` limitation (read once at PWA launch) is documented in `DEVELOPMENT.md`, not worked around.

**US-12 (P2) Reduced motion and touch respected.** Theme changes never animate layout; the crossfade on the toggle icon and the tile ring obey `prefers-reduced-motion`.
AC: only `opacity`/`transform`/`color`/`background-color` transitions are added, all ≤ `--motion-base`; the existing global reduced-motion rule flattens them; palette tiles are `tap-row`-style targets ≥ 44px tall on coarse pointers.

## 5. Design specification

### 5.1 Token layering (in `web/src/index.css`)

Order matters; each block overrides the previous one, and every token must exist in the bare `:root` block (that is the classic unreadable-page bug).

```
:root                                          → Paper & ink, dark  (today's values, unchanged)
:root[data-theme="light"]                      → Paper & ink, light
:root[data-palette="graphite"]                 → Graphite, dark
:root[data-palette="graphite"][data-theme="light"] → Graphite, light
:root[data-palette="harbor"]                   → Harbor, dark
:root[data-palette="harbor"][data-theme="light"]   → Harbor, light
```

Add to every block: `color-scheme: dark|light`, and the four terminal tokens as **hex strings** (xterm parses hex reliably; do not hand it `hsl(var(--x))`). Also add a dark-terminal fallback set that `Keep the terminal dark` can read: the palette's dark block defines `--term-*` as usual; the light block *also* defines `--term-dark-bg`, `--term-dark-fg`, `--term-dark-cursor`, `--term-dark-selection` with the dark values, so TerminalView can pick either set from computed styles without knowing the palette.

Expose one new Tailwind colour in `@theme inline`: `--color-terminal: var(--term-bg);` → class `bg-terminal`.

### 5.2 Palette values (HSL triples, same format as today)

**Paper & ink — dark** (unchanged): as in `:root` today. Terminal: `bg #121714 · fg #e6ddd0 · cursor #8fbfa8 · selection #d9a83e44`.

**Paper & ink — light**

| token | value | | token | value |
|---|---|---|---|---|
| background | `42 28% 96%` | | accent | `150 18% 89%` |
| foreground | `160 14% 12%` | | accent-foreground | `152 32% 26%` |
| card | `40 30% 99%` | | highlight | `38 72% 34%` |
| card-foreground | `160 14% 12%` | | destructive | `8 62% 44%` |
| primary | `152 30% 34%` | | destructive-foreground | `40 30% 98%` |
| primary-foreground | `42 30% 97%` | | border | `40 14% 85%` |
| secondary | `40 18% 91%` | | input | `40 14% 80%` |
| secondary-foreground | `160 10% 22%` | | ring | `152 30% 40%` |
| muted | `40 18% 91%` | | muted-foreground | `158 8% 40%` |

Terminal: `bg #f7f4ee · fg #1c2320 · cursor #3f7a62 · selection #b8862b40`.

**Graphite — dark**

| token | value | | token | value |
|---|---|---|---|---|
| background | `222 12% 9%` | | accent | `220 10% 19%` |
| foreground | `220 14% 90%` | | accent-foreground | `213 46% 74%` |
| card | `222 11% 12%` | | highlight | `40 58% 62%` |
| card-foreground | `220 14% 90%` | | destructive | `4 58% 58%` |
| primary | `213 42% 64%` | | destructive-foreground | `222 12% 9%` |
| primary-foreground | `222 12% 9%` | | border | `222 9% 21%` |
| secondary | `222 9% 17%` | | input | `222 9% 25%` |
| secondary-foreground | `220 12% 84%` | | ring | `213 42% 58%` |
| muted | `222 9% 17%` | | muted-foreground | `220 8% 62%` |

Terminal: `bg #13161b · fg #e3e7ee · cursor #7fa9dd · selection #d7a94a44`.

**Graphite — light**

| token | value | | token | value |
|---|---|---|---|---|
| background | `220 14% 97%` | | accent | `216 30% 91%` |
| foreground | `222 22% 12%` | | accent-foreground | `216 54% 30%` |
| card | `0 0% 100%` | | highlight | `36 74% 34%` |
| card-foreground | `222 22% 12%` | | destructive | `4 64% 46%` |
| primary | `216 52% 40%` | | destructive-foreground | `0 0% 100%` |
| primary-foreground | `220 14% 98%` | | border | `220 12% 86%` |
| secondary | `220 14% 92%` | | input | `220 12% 81%` |
| secondary-foreground | `222 16% 24%` | | ring | `216 52% 46%` |
| muted | `220 14% 92%` | | muted-foreground | `220 9% 42%` |

Terminal: `bg #f6f7f9 · fg #1a2030 · cursor #2f5fa6 · selection #b7842a40`.

**Harbor — dark**

| token | value | | token | value |
|---|---|---|---|---|
| background | `212 28% 9%` | | accent | `208 24% 19%` |
| foreground | `210 24% 91%` | | accent-foreground | `200 62% 74%` |
| card | `212 26% 12%` | | highlight | `24 76% 62%` |
| card-foreground | `210 24% 91%` | | destructive | `6 60% 58%` |
| primary | `200 60% 62%` | | destructive-foreground | `212 28% 9%` |
| primary-foreground | `212 28% 9%` | | border | `212 20% 21%` |
| secondary | `212 20% 17%` | | input | `212 20% 25%` |
| secondary-foreground | `210 20% 84%` | | ring | `200 60% 56%` |
| muted | `212 20% 17%` | | muted-foreground | `210 12% 62%` |

Terminal: `bg #0f161f · fg #e4eaf1 · cursor #6cb8e6 · selection #e69a5a44`.

**Harbor — light**

| token | value | | token | value |
|---|---|---|---|---|
| background | `208 40% 97%` | | accent | `206 40% 91%` |
| foreground | `214 32% 12%` | | accent-foreground | `206 72% 30%` |
| card | `0 0% 100%` | | highlight | `22 80% 36%` |
| card-foreground | `214 32% 12%` | | destructive | `6 66% 46%` |
| primary | `206 70% 38%` | | destructive-foreground | `0 0% 100%` |
| primary-foreground | `208 40% 98%` | | border | `208 24% 86%` |
| secondary | `208 30% 92%` | | input | `208 24% 81%` |
| secondary-foreground | `214 22% 24%` | | ring | `206 70% 44%` |
| muted | `208 30% 92%` | | muted-foreground | `212 12% 42%` |

Terminal: `bg #f4f8fc · fg #131c28 · cursor #1f6fb0 · selection #d9812e40`.

Values are a starting point tuned by eye against the token roles; the implementer should check the two pairs most likely to drift under 4.5:1 — `muted-foreground` on `background` and `highlight` on `secondary` (inline code) — in each light palette and darken the foreground by a few points of lightness where needed, never lighten the background.

### 5.3 Briefing on a light page

Named themes: keep `--brief` (the mid tone) as is; override wash and ink for light.

```css
:root[data-theme="light"] [data-brief='sunrise'] { --brief-wash: 32 60% 92%;  --brief-ink: 32 70% 32%; }
:root[data-theme="light"] [data-brief='ember']   { --brief-wash: 12 55% 92%;  --brief-ink: 12 66% 34%; }
:root[data-theme="light"] [data-brief='forest']  { --brief-wash: 150 30% 91%; --brief-ink: 150 40% 26%; }
:root[data-theme="light"] [data-brief='monsoon'] { --brief-wash: 200 45% 92%; --brief-ink: 200 56% 30%; }
:root[data-theme="light"] [data-brief='dusk']    { --brief-wash: 268 40% 93%; --brief-ink: 268 46% 36%; }
:root[data-theme="light"] [data-brief='frost']   { --brief-wash: 186 40% 92%; --brief-ink: 186 50% 28%; }
:root[data-theme="light"] [data-brief='saffron'] { --brief-wash: 28 70% 92%;  --brief-ink: 28 80% 32%; }
:root[data-theme="light"] [data-brief='indigo']  { --brief-wash: 232 44% 93%; --brief-ink: 232 50% 36%; }
:root[data-theme="light"] [data-brief='moss']    { --brief-wash: 96 30% 91%;  --brief-ink: 96 40% 26%; }
:root[data-theme="light"] [data-brief='clay']    { --brief-wash: 18 44% 92%;  --brief-ink: 18 52% 32%; }
:root[data-theme="light"] [data-brief='tide']    { --brief-wash: 172 40% 91%; --brief-ink: 172 48% 26%; }
:root[data-theme="light"] [data-brief='orchid']  { --brief-wash: 300 34% 93%; --brief-ink: 300 42% 36%; }
```

Model-made palettes (`briefStyle(b, prefs, light)`): when `light` is true use `--brief: h s% 45%`, `--brief-wash: h (s×0.45)% 92%`, `--brief-ink: h min(85, s+6)% 32%`, `--brief-2: h2 s% 48%`. The `light` flag comes from `useAppearance().resolved` at the two call sites (`TodayView.tsx:186`, `BriefingDialog.tsx:62`); do not read the DOM inside the pure function.

### 5.4 Code blocks

Import both stylesheets as strings and inject the active one:

```ts
import githubDark from 'highlight.js/styles/github-dark.css?inline';
import githubLight from 'highlight.js/styles/github.css?inline';
```

A tiny `<CodeTheme />` component (rendered once in `App`) outputs `<style>{resolved === 'dark' ? githubDark : githubLight}</style>`. Remove the static import from `main.tsx`. Add `web/src/vite-env.d.ts` with `/// <reference types="vite/client" />` so the `?inline` module type resolves (there is no `.d.ts` in `web/src` today). Add to `index.css`, unlayered so it outranks the injected sheet by specificity:

```css
.md pre code.hljs { background: transparent; padding: 0; }
```

### 5.5 Paper grain and selection

Keep `body::before` grain in both modes (it is what makes the paper read as paper); raise its opacity to `0.07` in light so it stays visible on the brighter ground. `::selection` already uses `--highlight`; fine in both.

## 6. Implementation plan, file by file

### `web/index.html`
- `<meta name="color-scheme" content="dark light">`.
- Remove the hardcoded `class="dark"`; the script below sets it.
- Add **before** the module script and before any stylesheet:

```html
<script>
  (function () {
    try {
      var s = JSON.parse(localStorage.getItem('cc.appearance') || '{}');
      var mode = s.mode || 'dark', palette = s.palette || 'paper';
      var dark = mode === 'system' ? matchMedia('(prefers-color-scheme: dark)').matches : mode !== 'light';
      var h = document.documentElement;
      h.dataset.theme = dark ? 'dark' : 'light';
      h.dataset.palette = palette;
      h.classList.toggle('dark', dark);
    } catch (e) {}
  })();
</script>
```

Keep the constants in this script identical to `lib/appearance.ts` (`KEY`, defaults). Comment both sides to say so.

### `web/src/lib/appearance.ts` (new)

```ts
export type ThemeMode = 'system' | 'light' | 'dark';
export type Palette = 'paper' | 'graphite' | 'harbor';
export interface Appearance { mode: ThemeMode; palette: Palette; terminalDark: boolean }

export const DEFAULT_APPEARANCE: Appearance = { mode: 'dark', palette: 'paper', terminalDark: false };
export const PALETTES: { id: Palette; name: string; blurb: string }[] = [
  { id: 'paper',    name: 'Paper & ink', blurb: 'Green-black and cream. The console’s own look.' },
  { id: 'graphite', name: 'Graphite',    blurb: 'Neutral slate with a steel-blue accent.' },
  { id: 'harbor',   name: 'Harbor',      blurb: 'Deep navy, marine blue, a coral highlight.' },
];

export function getAppearance(): Appearance;                 // read + validate localStorage, fall back per field
export function setAppearance(patch: Partial<Appearance>): void; // merge, persist, apply(), notify
export function resolvedTheme(a?: Appearance): 'light' | 'dark';
export function subscribe(cb: () => void): () => void;       // module-level listener set
export function useAppearance(): Appearance & { resolved: 'light' | 'dark' }; // useSyncExternalStore
export function terminalTheme(a?: Appearance): { background; foreground; cursor; selectionBackground }; // reads --term-* (or --term-dark-*) from computed styles
```

`apply()` sets `data-theme`, `data-palette`, toggles `.dark`, then updates `<meta name="theme-color">` from `getComputedStyle(document.body).backgroundColor`. In `system` mode it attaches one `matchMedia('(prefers-color-scheme: dark)')` change listener (detached when leaving system mode). Validate values against the union types; unknown values fall back to defaults.

### `web/src/index.css`
- Restructure tokens per §5.1; add `--term-*` (and `--term-dark-*` in light blocks); add `--color-terminal` to `@theme inline`.
- Light overrides for `[data-brief]` per §5.3; grain opacity per §5.5; `.md pre code.hljs` rule per §5.4.
- Header comment: "Theme and palette are attributes on `<html>`; components never branch on them."

### `web/src/App.tsx`
- Render `<CodeTheme />` once near `<Toasts />`.
- Add the quick toggle button (US-7) in the header's right cluster, before the Settings gear, wrapped in the same `Tooltip` pattern.

### `web/src/components/SettingsPage.tsx`
- New `AppearanceCard` (US-6), placed first in `SettingsPage`. Use `SectionTitle` with Phosphor `PaintBrush`. Segmented control: three `Button variant="outline" size="sm"` in a `inline-flex rounded-md border` group, selected one `bg-accent text-accent-foreground`, `aria-pressed`. Palette tiles: `<button data-palette={id} className="rounded-lg border border-border bg-background p-3 text-left …">` containing name, blurb and four `size-4 rounded-sm` swatches (`bg-background border`, `bg-card border`, `bg-primary`, `bg-highlight`). Because the tile sets `data-palette` on itself, its own tokens resolve to that palette; it also needs `data-theme` set to the *resolved* theme so the light/dark split applies inside the tile — read it from `useAppearance().resolved`. Switch *Keep the terminal dark* with helper text "The chrome follows the theme; the terminal stays on the palette's dark colours."

### `web/src/components/TerminalView.tsx`
- Replace the hex theme with `terminalTheme()`; in the mount effect, `subscribe(() => { term.options.theme = terminalTheme(); })` and unsubscribe on cleanup. Replace `bg-[#121714]` with `bg-terminal`; when `terminalDark` is on, the wrapper's background must be the dark terminal token — simplest is to set `style={{ background: theme.background }}` from the same `terminalTheme()` result rather than a class.

### `web/src/components/BriefArt.tsx`, `TodayView.tsx`, `BriefingDialog.tsx`
- `briefStyle(b, prefs, light: boolean)` per §5.3; callers pass `useAppearance().resolved === 'light'`.

### `web/src/main.tsx`
- Remove `import 'highlight.js/styles/github-dark.css'`.

### `web/src/vite-env.d.ts` (new)
- `/// <reference types="vite/client" />`

### Docs
- `CLAUDE.md` Style line: append "Theme = `data-theme`/`data-palette` on `<html>` (see `lib/appearance.ts`); never `dark:` variants, never colour literals."
- `docs/DEVELOPMENT.md` Web layout: one bullet for `lib/appearance.ts` (storage key, defaults, the pre-paint script contract, the PWA status-bar limitation).

## 7. Suggested commits

1. **Tokens + switching:** `index.html` script, `index.css` layering with all six token sets, `lib/appearance.ts`, `vite-env.d.ts`, header quick toggle. (US-1 to US-5, US-7, US-11 partly.) Ship and look at every view in light before continuing.
2. **Settings › Appearance card.** (US-6, US-12.)
3. **Follow-the-theme:** terminal, code blocks, briefing. (US-8, US-9, US-10.)
4. **Docs:** `CLAUDE.md`, `DEVELOPMENT.md`, and move this file's status to "implemented".

## 8. Verification checklist

Run in the user's Chrome against `http://<server-host>:8877` after each deploy (hard reload once). For each of the 6 palette × mode combinations:

- Login screen (log out or open a private window): card, input, error state, shake.
- Chat: a message with a fenced code block, an inline path chip, a tool card in each status, a permission card, the composer and slash palette, model/permission/effort selects open.
- Today: header with a named theme **and** with a model-made palette; the briefing dialog; Briefing settings palette chips.
- Terminal: ★ claude tab and an ad-hoc shell; toggle *Keep the terminal dark* and confirm the chrome stays light while xterm goes dark; recolour happens without reopening.
- Config and Settings: all cards, the sticky save bar, dialogs (API key add/edit, delete confirm).
- Browser tab: toolbar over the noVNC iframe.
- Tooltips, dropdowns, toasts, the reconnecting dot.

Then: `System` mode with the OS toggled while the page is open; reload in light shows no dark flash; 375px width header still fits with the extra button; `prefers-reduced-motion` flattens the toggle crossfade; `<meta name="theme-color">` changes with the theme (DevTools › Elements).

## 9. Deploy notes

Web-only: no `systemctl restart`. Follow `/deploy`, with one safety tweak: `vite build` empties `web/dist` before it starts, so a build that fails halfway leaves the live app with no frontend. Build into a sibling and swap:

```bash
ssh "$CONSOLE_HOST" 'export PATH=$HOME/.local/bin:$PATH && cd '"$CONSOLE_APP_DIR"'/web \
  && npx tsc -b --force && npx vite build --outDir dist-next && rm -rf dist && mv dist-next dist && echo WEB_OK'
```

`package.json` does not change (no new dependencies), so no `npm install` on the server.

## 10. Pitfalls the implementer should not relearn

- **Every token in bare `:root`.** A token defined only inside a `[data-theme]` block is undefined in the other theme and the page renders one theme's text on the other's ground.
- **Specificity of the `:root[...]` blocks** beats a bare `:root`; keep them in the order given so palette-light overrides palette-dark overrides paper-light overrides paper-dark.
- **Radix portals** render into `<body>`, which is inside `<html data-theme>`, so tooltips, selects and dialogs inherit correctly. Nothing to do, but do not move the attributes to `#root`.
- **xterm needs hex.** It does not resolve CSS custom properties; read them with `getComputedStyle(document.documentElement).getPropertyValue('--term-bg').trim()`.
- **`?inline` CSS needs `vite/client` types** or `tsc -b` fails on the import.
- **`briefStyle` is a pure function called in render** — pass the theme in, do not read `document` inside it.
- **`.md code:not(pre code)` is unlayered** and outranks utilities; the new `.md pre code.hljs` rule must also be unlayered.
- **The pre-paint script and `lib/appearance.ts` share constants by copy.** If the storage key or defaults change, change both.
- **iOS PWA status bar** colour is read once at launch from `apple-mobile-web-app-status-bar-style`; a theme change inside the running PWA cannot update it. Document, do not fight it.
