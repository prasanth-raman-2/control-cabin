import { useSyncExternalStore } from 'react';

/**
 * Theme + palette, entirely client-side — plus the chat scene (`scene`: the
 * robot crew in the chat's gutters, its backdrop only, or off; `sceneMotion`:
 * whether the crew may move). Those two are rendered by React
 * (`components/ChatScene.tsx`) and need no `<html>` attribute.
 *
 * Nothing here reaches the server: appearance is a device preference (the
 * phone may legitimately look different from the desk), stored the same way
 * as `cc.briefing.seen`. `<html data-theme data-palette>` carries the theme —
 * components read semantic tokens (`bg-background`, …) and never branch on
 * either attribute; see CLAUDE.md.
 *
 * The storage key and defaults below are duplicated in the pre-paint script
 * in `index.html`, which must run before this module loads (before React,
 * before the stylesheet) so a reload never flashes the wrong theme. If either
 * changes, change both.
 */
export type ThemeMode = 'system' | 'light' | 'dark';
export type Palette = 'aurora' | 'paper' | 'graphite' | 'harbor';
export type Scene = 'crew' | 'backdrop' | 'off';
export interface Appearance {
  mode: ThemeMode;
  palette: Palette;
  /** the chrome follows the theme; the terminal can stay on the dark colours */
  terminalDark: boolean;
  scene: Scene;
  /** false = the crew holds still */
  sceneMotion: boolean;
}

const KEY = 'cc.appearance';
export const DEFAULT_APPEARANCE: Appearance = { mode: 'dark', palette: 'aurora', terminalDark: false, scene: 'crew', sceneMotion: true };
export const PALETTES: { id: Palette; name: string; blurb: string }[] = [
  { id: 'aurora', name: 'Aurora', blurb: 'Indigo night, lavender, a mint highlight. The default.' },
  { id: 'paper', name: 'Paper & ink', blurb: 'Green-black and cream. The original look.' },
  { id: 'graphite', name: 'Graphite', blurb: 'Neutral slate with a steel-blue accent.' },
  { id: 'harbor', name: 'Harbor', blurb: 'Deep navy, marine blue, a coral highlight.' },
];
export const SCENES: { id: Scene; name: string }[] = [
  { id: 'crew', name: 'The crew' },
  { id: 'backdrop', name: 'Backdrop only' },
  { id: 'off', name: 'Off' },
];

const isMode = (x: unknown): x is ThemeMode => x === 'system' || x === 'light' || x === 'dark';
const isPalette = (x: unknown): x is Palette => x === 'aurora' || x === 'paper' || x === 'graphite' || x === 'harbor';
const isScene = (x: unknown): x is Scene => x === 'crew' || x === 'backdrop' || x === 'off';

/** Read + validate localStorage. Unavailable or corrupt storage falls back to the default silently. */
export function getAppearance(): Appearance {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) || '{}') as Partial<Appearance>;
    return {
      mode: isMode(raw.mode) ? raw.mode : DEFAULT_APPEARANCE.mode,
      palette: isPalette(raw.palette) ? raw.palette : DEFAULT_APPEARANCE.palette,
      terminalDark: typeof raw.terminalDark === 'boolean' ? raw.terminalDark : DEFAULT_APPEARANCE.terminalDark,
      scene: isScene(raw.scene) ? raw.scene : DEFAULT_APPEARANCE.scene,
      sceneMotion: typeof raw.sceneMotion === 'boolean' ? raw.sceneMotion : DEFAULT_APPEARANCE.sceneMotion,
    };
  } catch {
    return DEFAULT_APPEARANCE;
  }
}

function computeResolved(a: Appearance): 'light' | 'dark' {
  if (a.mode === 'system') {
    return typeof matchMedia !== 'undefined' && matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  }
  return a.mode === 'light' ? 'light' : 'dark';
}

/** The resolved theme for a given (or the current) appearance — `system` follows the OS. */
export function resolvedTheme(a: Appearance = appearance): 'light' | 'dark' {
  return computeResolved(a);
}

let appearance: Appearance = getAppearance();
// useSyncExternalStore compares snapshots by reference. `appearance` only gets a
// new reference from setAppearance(), but `system` mode can change `resolved`
// without either field changing — so the hook's snapshot is this separate
// object, rebuilt (and only then) whenever something the page should react to
// actually changes.
let snapshot: Appearance & { resolved: 'light' | 'dark' } = { ...appearance, resolved: computeResolved(appearance) };

const listeners = new Set<() => void>();
function notify(): void {
  snapshot = { ...appearance, resolved: computeResolved(appearance) };
  for (const cb of listeners) cb();
}

let mql: MediaQueryList | null = null;
let onMqlChange: (() => void) | null = null;

/** Sets the DOM attributes, the `.dark` class, and `<meta name="theme-color">`. */
function apply(): void {
  const dark = computeResolved(appearance) === 'dark';
  const h = document.documentElement;
  h.dataset.theme = dark ? 'dark' : 'light';
  h.dataset.palette = appearance.palette;
  h.classList.toggle('dark', dark);

  try {
    const bg = getComputedStyle(document.body).backgroundColor;
    if (bg) {
      let meta = document.querySelector('meta[name="theme-color"]');
      if (!meta) {
        meta = document.createElement('meta');
        meta.setAttribute('name', 'theme-color');
        document.head.appendChild(meta);
      }
      meta.setAttribute('content', bg);
    }
  } catch {
    // theme-color is cosmetic (US-11, P2) — never let it block a theme switch
  }

  // `system` mode tracks the OS live; every other mode has nothing to listen to.
  if (appearance.mode === 'system' && !mql) {
    mql = matchMedia('(prefers-color-scheme: dark)');
    onMqlChange = () => {
      apply();
      notify();
    };
    mql.addEventListener('change', onMqlChange);
  } else if (appearance.mode !== 'system' && mql) {
    mql.removeEventListener('change', onMqlChange!);
    mql = null;
    onMqlChange = null;
  }
}

/** Merge a patch, persist, and apply immediately — there is no Save button. */
export function setAppearance(patch: Partial<Appearance>): void {
  appearance = {
    mode: patch.mode !== undefined && isMode(patch.mode) ? patch.mode : appearance.mode,
    palette: patch.palette !== undefined && isPalette(patch.palette) ? patch.palette : appearance.palette,
    terminalDark: patch.terminalDark !== undefined ? !!patch.terminalDark : appearance.terminalDark,
    scene: patch.scene !== undefined && isScene(patch.scene) ? patch.scene : appearance.scene,
    sceneMotion: patch.sceneMotion !== undefined ? !!patch.sceneMotion : appearance.sceneMotion,
  };
  try {
    localStorage.setItem(KEY, JSON.stringify(appearance));
  } catch {
    // a private window or a full quota should not stop the theme from applying
  }
  apply();
  notify();
}

export function subscribe(cb: () => void): () => void {
  listeners.add(cb);
  return () => listeners.delete(cb);
}

export function useAppearance(): Appearance & { resolved: 'light' | 'dark' } {
  return useSyncExternalStore(subscribe, () => snapshot, () => snapshot);
}

/**
 * The four terminal colours as hex strings, read from computed style. xterm
 * does not resolve CSS custom properties, so this — not `hsl(var(--x))` — is
 * what `TerminalView` hands to `term.options.theme`.
 *
 * When the resolved theme is light and `terminalDark` is on, the dark-terminal
 * fallback tokens are read instead — defined only on the light palette blocks
 * (see index.css §5.1), so this never needs to know which palette is active.
 */
export function terminalTheme(a: Appearance = appearance): {
  background: string;
  foreground: string;
  cursor: string;
  selectionBackground: string;
} {
  const cs = getComputedStyle(document.documentElement);
  const useDark = computeResolved(a) === 'light' && a.terminalDark;
  const read = (name: string) => cs.getPropertyValue(name).trim();
  return {
    background: read(useDark ? '--term-dark-bg' : '--term-bg'),
    foreground: read(useDark ? '--term-dark-fg' : '--term-fg'),
    cursor: read(useDark ? '--term-dark-cursor' : '--term-cursor'),
    selectionBackground: read(useDark ? '--term-dark-selection' : '--term-selection'),
  };
}

apply();
// The stylesheet may not have painted yet on the very first tick (module
// scripts run before a render-blocking `<link>` is guaranteed applied), so the
// theme-color meta gets one more pass once the frame has actually painted.
if (typeof requestAnimationFrame !== 'undefined') requestAnimationFrame(apply);
