/**
 * External links never navigate the console itself away — a plain click on a
 * link to another site would otherwise drop the chat, the terminal and every
 * unsaved editor with it.
 *
 * One global guard (installed from `main.tsx`) covers every `<a>` the app
 * renders — chat markdown, news and briefing items, settings pages, mermaid
 * SVG links — with no per-component work. It runs in the capture phase on
 * `document`, i.e. before any React handler: a component that wants to handle
 * an external link click itself should give the anchor a `target` (the guard
 * then stays out of it) or use a button.
 *
 * Left alone, on purpose:
 * - same-origin links: the console's own routes and `/api/…` downloads;
 * - links with a `download` attribute;
 * - non-http(s) URLs: mailto:, tel:, javascript:, blob:, data:, …;
 * - clicks with a modifier key, and any button but the primary one — the
 *   browser already opens those in a new tab or window (middle-click fires
 *   `auxclick`, not `click`, so it never reaches the guard at all);
 * - clicks something already called `preventDefault()` on;
 * - anchors whose `target` is anything but `_self` (they already open elsewhere).
 */

/** True when `href` is an http(s) URL on an origin other than `origin` (the console's own). */
export function shouldOpenInNewTab(href: string, origin: string): boolean {
  let url: URL;
  try {
    url = new URL(href, origin);
  } catch {
    return false;
  }
  return (url.protocol === 'http:' || url.protocol === 'https:') && url.origin !== origin;
}

/** What the guard needs to know about one click on a link — plain data, so the decision is testable without a DOM. */
export interface LinkClick {
  /** The anchor's URL (absolute, or relative to `origin`). */
  href: string;
  /** The console's own origin (`location.origin`). */
  origin: string;
  /** `MouseEvent.button`: 0 is the primary button. */
  button: number;
  /** Ctrl, Meta, Shift or Alt was held. */
  modified: boolean;
  defaultPrevented: boolean;
  /** The anchor has a `download` attribute. */
  download: boolean;
  /** The anchor's `target` attribute, or null when it has none. */
  target: string | null;
}

/** Whether the guard takes this click over and opens the link in a new tab instead. */
export function shouldIntercept(c: LinkClick): boolean {
  if (c.defaultPrevented || c.button !== 0 || c.modified || c.download) return false;
  const target = c.target?.trim().toLowerCase();
  if (target && target !== '_self') return false;
  return shouldOpenInNewTab(c.href, c.origin);
}

const XLINK_NS = 'http://www.w3.org/1999/xlink';

/** The nearest `<a>` (HTML or SVG) the click went through, shadow roots included. */
function anchorOf(e: MouseEvent): Element | null {
  for (const node of e.composedPath()) {
    if (node instanceof Element && node.localName === 'a') return node;
  }
  return null;
}

/** An anchor's resolved URL; SVG anchors keep theirs in `href` or the older `xlink:href`. */
function hrefOf(a: Element): string | null {
  if (a instanceof HTMLAnchorElement) return a.getAttribute('href') === null ? null : a.href;
  const raw = a.getAttribute('href') ?? a.getAttributeNS(XLINK_NS, 'href');
  if (raw === null) return null;
  try {
    return new URL(raw, document.baseURI).href;
  } catch {
    return null;
  }
}

function onClick(e: MouseEvent): void {
  const a = anchorOf(e);
  if (!a) return;
  const href = hrefOf(a);
  if (href === null) return;
  const intercept = shouldIntercept({
    href,
    origin: window.location.origin,
    button: e.button,
    modified: e.ctrlKey || e.metaKey || e.shiftKey || e.altKey,
    defaultPrevented: e.defaultPrevented,
    download: a.hasAttribute('download'),
    target: a.getAttribute('target'),
  });
  if (!intercept) return;
  e.preventDefault();
  window.open(href, '_blank', 'noopener,noreferrer');
}

let installed = false;

/** Install the guard once, for the life of the page. */
export function installExternalLinkGuard(): void {
  if (installed) return;
  installed = true;
  document.addEventListener('click', onClick, { capture: true });
}

/**
 * Props that make a rendered link open in a new tab — for anchors whose href
 * is not known in advance (markdown). In-page `#…` links (GFM footnotes) and
 * mail/phone links stay as they are; everything else, relative links
 * included, opens beside the console rather than in place of it.
 */
export function newTabProps(href: string | undefined): { target?: '_blank'; rel?: string } {
  if (!href || href.startsWith('#') || /^(mailto|tel|sms):/i.test(href)) return {};
  return { target: '_blank', rel: 'noopener noreferrer' };
}
