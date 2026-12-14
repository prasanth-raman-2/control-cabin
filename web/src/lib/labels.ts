/**
 * Human labels for chats and sessions (S2).
 *
 * Raw hex ids ("session d3f52a76", "14c2cf32") are never a label a person can
 * act on. Everything that renders a chat/session row goes through here so the
 * fallback chain is identical in all three lists: title → first prompt → time.
 */

/** "9m ago" / "3h ago" / "2d ago" — empty string for a missing timestamp. */
export function timeAgo(when: string | number | null | undefined): string {
  if (when === null || when === undefined) return '';
  const t = typeof when === 'number' ? when : new Date(when).getTime();
  if (!Number.isFinite(t)) return '';
  const s = (Date.now() - t) / 1000;
  if (s < 3600) return `${Math.max(1, Math.floor(s / 60))}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  return `${Math.floor(s / 86400)}d ago`;
}

/**
 * True for strings that are really an id wearing a title's clothes — either a
 * bare hex blob or one of the old `session <hex>` / `c<epoch>-<n>` fallbacks
 * that got persisted before this helper existed.
 */
export function looksLikeRawId(s: string | null | undefined): boolean {
  if (!s) return true;
  const t = s.trim();
  if (!t) return true;
  return (
    /^[0-9a-f]{6,}$/i.test(t) ||
    /^session\s+[0-9a-f-]{6,}$/i.test(t) ||
    /^untitled session$/i.test(t) ||
    /^c\d{10,}-\d+$/.test(t)
  );
}

/** Trim a prompt down to a row-sized label. */
export function promptLabel(prompt: string | null | undefined, max = 42): string | null {
  if (!prompt) return null;
  const flat = prompt.replace(/\s+/g, ' ').trim();
  if (!flat) return null;
  return flat.length > max ? `${flat.slice(0, max).trimEnd()}…` : flat;
}

/** Last resort: "Untitled · 9m ago" (or plain "Untitled" with no timestamp). */
export function untitledLabel(when: string | number | null | undefined): string {
  const ago = timeAgo(when);
  return ago ? `Untitled · ${ago}` : 'Untitled';
}

/** Model families we know how to name. Order matters only for the regex scan. */
const MODEL_FAMILIES = ['fable', 'opus', 'sonnet', 'haiku'] as const;

/**
 * C2: a model id is not a label. `claude-sonnet-4-5-20250929` → `sonnet 4.5`,
 * `claude-opus-5[1m]` → `opus 5 ·1m`. Aliases ("sonnet") pass straight through
 * and anything unrecognised degrades to the id with its date stamp trimmed —
 * the full id always stays reachable in a tooltip / the session dropdown.
 */
export function modelLabel(id: string | null | undefined): string | null {
  if (!id) return null;
  const raw = id.trim();
  if (!raw) return null;

  const oneMillion = /\[1m\]/i.test(raw);
  let s = raw.replace(/\[1m\]/gi, '');
  s = s
    .replace(/^[a-z]{2,4}\.anthropic\./i, '') // bedrock region prefix
    .replace(/^anthropic\//i, '') // openrouter-style vendor prefix
    .replace(/^claude[-.]?/i, '')
    .replace(/-v\d+:\d+$/i, '') // bedrock version suffix
    .replace(/[@-]\d{8}$/, '') // date stamp
    .replace(/-latest$/i, '');

  const family = MODEL_FAMILIES.find((f) => new RegExp(`(^|[-_.])${f}([-_.]|$)`, 'i').test(s));
  let label: string;
  if (family) {
    const version = s
      .replace(new RegExp(family, 'i'), ' ')
      .split(/[-_.\s]+/)
      .filter((part) => /^\d+$/.test(part))
      .join('.');
    label = version ? `${family} ${version}` : family;
  } else {
    label = s.replace(/[-_]+/g, ' ').trim() || raw;
  }
  return oneMillion ? `${label} ·1m` : label;
}

/** title → first prompt → "Untitled · <time>". Never an id. */
export function chatLabel(
  source: { title?: string | null; prompt?: string | null; when?: string | number | null },
): string {
  if (source.title && !looksLikeRawId(source.title)) return source.title;
  return promptLabel(source.prompt) ?? untitledLabel(source.when ?? null);
}
