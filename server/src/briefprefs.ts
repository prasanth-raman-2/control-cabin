/**
 * What the briefing — and the news collector that feeds it — are told to be.
 *
 * Split out of briefing.ts so the collector can read the same topics, sources
 * and avoid-list without importing the briefing (which imports the collector:
 * a cycle). Everything here is resolved from the settings screen first and the
 * operator's config.ini second, and is editable at runtime.
 */
import { config } from './config.js';
import * as store from './db.js';
import { localDate } from './planner.js';

export type Half = 'tech' | 'world';
export interface Topic {
  text: string;
  /** which half of the briefing this topic feeds — the model used to guess */
  half: Half;
}
export const SECTIONS = ['quest', 'yesterday', 'focus', 'learn', 'tech', 'world', 'reflect', 'progress'] as const;
export type SectionName = (typeof SECTIONS)[number];

/**
 * Twelve looks the briefing can wear. The model picks one by NAME — it never sends
 * colour. Each name maps to a token override in index.css, so a themed briefing
 * still obeys the design system and cannot inject a raw hex value.
 */
export const THEMES = [
  'sunrise', 'ember', 'forest', 'monsoon', 'dusk', 'frost',
  'saffron', 'indigo', 'moss', 'clay', 'tide', 'orchid',
] as const;
export type Theme = (typeof THEMES)[number];

/**
 * Icons the model may choose from, by Phosphor name. An allowlist because a
 * hallucinated icon name renders as nothing, and because the design system says
 * Phosphor, not emoji.
 */
export const ICONS = [
  'Rocket', 'Brain', 'CircuitryIcon', 'Cpu', 'Code', 'Bug', 'Lightning', 'Sparkle', 'Globe',
  'ChartLine', 'Buildings', 'Bank', 'Scales', 'Newspaper', 'CloudRain', 'Sun', 'Wind',
  'Wrench', 'Package', 'ShieldCheck', 'Lock', 'Database', 'CloudArrowUp', 'Robot',
  'Flask', 'Compass', 'MapPin', 'Train', 'Airplane', 'CurrencyDollar', 'TrendUp', 'TrendDown',
  'Books', 'GraduationCap', 'Handshake', 'Megaphone', 'Fire', 'Target', 'Trophy', 'Confetti',
] as const;
export type IconName = (typeof ICONS)[number];

/** The most items one half may carry — the collector's ceiling, and the briefing's. */
export const MAX_ITEMS = 50;

export interface BriefingPrefs {
  topics: Topic[];
  /**
   * Subjects the briefing must never build on: not in the news, not in the
   * quest, not in the lesson or the suggestions. "I moved on from X" lives
   * here — the model reads its own last week of output and would otherwise
   * keep going.
   */
  avoidTopics: string[];
  about: string;
  goals: string;
  hour: number;
  timezone: string;
  /** how it should talk to you */
  tone: 'plain' | 'warm' | 'blunt' | 'playful';
  /** how many items the briefing shows per half (the collector has its own count) */
  techCount: number;
  worldCount: number;
  autoOpen: boolean;
  /** outlets to lean on, and outlets never to cite */
  preferredSources: string[];
  blockedSources: string[];
  quest: { enabled: boolean; maxMinutes: number; autoTodo: boolean };
  /** 'daily' lets the model pick a look; 'fixed' pins one */
  theme: { mode: 'daily' | 'fixed'; fixed: Theme };
  /** which panels appear, in this order */
  sections: SectionName[];
  /**
   * Every section that existed when `sections` was last saved. A section not
   * in this list is new since then, and is shown — otherwise a feature added
   * later would be invisible until someone found the "Show" button in settings.
   */
  sectionsKnown: SectionName[];
  /** the day-by-day parts: a lesson to take in, and a question to answer */
  growth: { learn: boolean; reflect: boolean };
  /** '' means the console default */
  model: string;
  effort: string;
}

/** Topics were a flat string list before halves existed; both shapes load. */
export function asTopics(raw: unknown, fallback: Topic[]): Topic[] {
  if (!Array.isArray(raw) || !raw.length) return fallback;
  const out: Topic[] = [];
  for (const t of raw) {
    if (typeof t === 'string' && t.trim()) out.push({ text: t.trim(), half: guessHalf(t) });
    else if (t && typeof (t as Topic).text === 'string' && (t as Topic).text.trim()) {
      out.push({ text: (t as Topic).text.trim(), half: (t as Topic).half === 'world' ? 'world' : 'tech' });
    }
  }
  return out.length ? out : fallback;
}
/** Only used when upgrading an old flat list, or seeding from config.ini. */
export function guessHalf(text: string): Half {
  return /politic|world|news|market|weather|sport/i.test(text) && !/tech|ai|llm|software|developer|web|typescript|code|open source|science/i.test(text)
    ? 'world'
    : 'tech';
}
export const strList = (raw: unknown, cap = 20): string[] =>
  Array.isArray(raw) ? raw.filter((x): x is string => typeof x === 'string' && !!x.trim()).map((x) => x.trim().slice(0, 80)).slice(0, cap) : [];

export function prefs(): BriefingPrefs {
  const saved = store.getPref<Partial<BriefingPrefs>>('briefing', {});
  const fallbackTopics: Topic[] = config.briefing.topics
    .split(';')
    .map((t) => t.trim())
    .filter(Boolean)
    .map((t) => ({ text: t, half: guessHalf(t) }));
  const q: Partial<BriefingPrefs['quest']> = saved.quest ?? {};
  const th: Partial<BriefingPrefs['theme']> = saved.theme ?? {};
  const g: Partial<BriefingPrefs['growth']> = saved.growth ?? {};
  return {
    growth: { learn: g.learn !== false, reflect: g.reflect !== false },
    topics: asTopics(saved.topics, fallbackTopics),
    avoidTopics: strList(saved.avoidTopics, 30),
    preferredSources: strList(saved.preferredSources),
    blockedSources: strList(saved.blockedSources),
    quest: {
      enabled: q.enabled !== false,
      maxMinutes: Number.isFinite(Number(q.maxMinutes)) ? Math.min(240, Math.max(5, Number(q.maxMinutes))) : 45,
      autoTodo: q.autoTodo === true,
    },
    theme: {
      mode: th.mode === 'fixed' ? 'fixed' : 'daily',
      fixed: THEMES.includes(th.fixed as Theme) ? (th.fixed as Theme) : 'forest',
    },
    ...migrateSections(saved.sections, saved.sectionsKnown),
    model: typeof saved.model === 'string' ? saved.model : '',
    effort: typeof saved.effort === 'string' ? saved.effort : '',
    about: typeof saved.about === 'string' ? saved.about : config.briefing.about,
    goals: typeof saved.goals === 'string' ? saved.goals : config.briefing.goals,
    hour: Number.isInteger(saved.hour) ? Math.min(23, Math.max(0, saved.hour as number)) : config.briefing.hour,
    timezone: typeof saved.timezone === 'string' && saved.timezone ? saved.timezone : config.briefing.timezone,
    tone: (['plain', 'warm', 'blunt', 'playful'] as const).includes(saved.tone as 'plain') ? (saved.tone as BriefingPrefs['tone']) : 'warm',
    techCount: Number.isInteger(saved.techCount) ? Math.min(MAX_ITEMS, Math.max(1, saved.techCount as number)) : 4,
    worldCount: Number.isInteger(saved.worldCount) ? Math.min(MAX_ITEMS, Math.max(0, saved.worldCount as number)) : 3,
    autoOpen: saved.autoOpen !== false,
  };
}

/**
 * The saved panel order, plus any section that did not exist when it was saved.
 * A new section slots in after the nearest older neighbour that is still shown,
 * so the default order is respected without disturbing the user's own.
 * Saves made before this field existed knew the original four.
 */
const ORIGINAL_SECTIONS: SectionName[] = ['quest', 'focus', 'tech', 'world'];
export function migrateSections(rawSections: unknown, rawKnown: unknown): { sections: SectionName[]; sectionsKnown: SectionName[] } {
  const isName = (x: unknown): x is SectionName => SECTIONS.includes(x as SectionName);
  const saved = Array.isArray(rawSections) ? rawSections.filter(isName) : null;
  if (!saved || !saved.length) return { sections: [...SECTIONS], sectionsKnown: [...SECTIONS] };
  const known = new Set(Array.isArray(rawKnown) ? rawKnown.filter(isName) : ORIGINAL_SECTIONS);
  const sections = [...saved];
  for (const name of SECTIONS) {
    if (known.has(name) || sections.includes(name)) continue;
    const before = SECTIONS.slice(0, SECTIONS.indexOf(name)).filter((n) => sections.includes(n));
    const anchor = before.length ? sections.indexOf(before[before.length - 1]) + 1 : 0;
    sections.splice(anchor, 0, name);
  }
  return { sections, sectionsKnown: [...SECTIONS] };
}

export const tz = () => prefs().timezone || undefined;
export const today = () => localDate(0, tz());
export const localHour = () =>
  Number(new Intl.DateTimeFormat('en-GB', { timeZone: tz(), hour: '2-digit', hour12: false }).format(new Date())) % 24;

/** The title's slug: what the briefing's `tech:…`, the archive's `news:…` and the saved list share. */
export function slugOf(title: string): string {
  return title.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 60);
}
/** A stable key for one briefing item, so "read" survives a re-render. */
export function itemKey(kind: string, title: string): string {
  return `${kind}:${slugOf(title)}`;
}

/** The same story from a second outlet has a different link; a hub URL is stable for ever. Match on both. */
export const canonUrl = (u: string) => u.replace(/^https?:\/\/(www\.)?/, '').replace(/[?#].*$/, '').replace(/\/+$/, '').toLowerCase();
export const canonTitle = (t: string) => t.toLowerCase().replace(/[^a-z0-9 ]+/g, '').split(/\s+/).filter((w) => w.length > 3).sort().join(' ');

/**
 * Does this text touch a subject on the avoid list? A word-boundary match on
 * each avoid entry, so "kotlin" catches "Kotlin 2.3 released" but "go" does not
 * catch "Google". A boundary is only demanded on a side where the entry
 * itself ends in a letter or digit, so "c++" still catches "C++26" and ".net"
 * catches "ASP.NET". The model is told the list too; this is the backstop.
 */
export function touchesAvoided(text: string, avoid: string[]): string | null {
  const hay = ` ${text.toLowerCase()} `;
  for (const raw of avoid) {
    const needle = raw.trim().toLowerCase();
    if (!needle) continue;
    const escaped = needle.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const lead = /^[a-z0-9]/.test(needle) ? '(^|[^a-z0-9])' : '';
    const trail = /[a-z0-9]$/.test(needle) ? '([^a-z0-9]|$)' : '';
    if (new RegExp(`${lead}${escaped}${trail}`, 'i').test(hay)) return raw;
  }
  return null;
}

/** The lines the prompt gets about what to steer clear of; '' when there is nothing. */
export function avoidBlock(avoid: string[]): string {
  if (!avoid.length) return '';
  return `\nTHEY HAVE MOVED ON FROM these subjects. Do not include news about them, do not
build a quest, lesson, suggestion or nudge around them, and do not treat older
briefings, todos or ratings that mention them as a signal to continue:
${avoid.map((a) => '- ' + a).join('\n')}\n`;
}
