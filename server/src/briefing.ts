/**
 * The morning briefing: one AI call a day that reads the todos and calendar —
 * and the last week of its own output — and says something specific.
 *
 * Since the news collector (news.ts) exists, the briefing no longer searches
 * the web for news: the collector runs earlier and writes the day's file, and
 * the briefing curates from it — picks, and the personal parts (quest, focus,
 * lesson, reflection). Without a file for the day it falls back to searching
 * on its own, with a smaller count, so a collector failure costs highlights,
 * not the morning.
 *
 * Generated on a timer rather than on first open because it takes tens of
 * seconds with web search, and nobody wants to watch a spinner before their
 * dashboard. If the machine was asleep at the appointed hour — routine for a
 * laptop — it generates on demand the first time it is asked for after that
 * hour, and the client says so. Before the hour it is not written at all: a
 * 00:30 request must not produce a "good morning" that the 06:00 run then
 * finds already done.
 */
import { existsSync } from 'node:fs';
import type { FastifyInstance } from 'fastify';
import { askAi, LONG_TIMEOUT_MS } from './ai.js';
import * as store from './db.js';
import { localDate } from './planner.js';
import { broadcast } from './ws.js';
import {
  asTopics, avoidBlock, canonTitle, canonUrl, ICONS, itemKey, localHour, MAX_ITEMS, prefs, SECTIONS, strList, THEMES, today, touchesAvoided, tz,
  type BriefingPrefs, type IconName, type SectionName, type Theme,
} from './briefprefs.js';
import { ensureNews, newsPrefs, type NewsDay, type NewsItem } from './news.js';

// Prefs, topics, themes and the icon allowlist live in briefprefs.ts, shared
// with the news collector. Only the prompt, the shape and the routes are here.
const TONE: Record<BriefingPrefs['tone'], string> = {
  plain: 'Write plainly and neutrally. No flourish.',
  warm: 'Write warmly, like a friend who respects their time.',
  blunt: 'Be blunt and direct. Short sentences. No softening.',
  playful: 'Be light and a little playful, without being silly or padding.',
};

/**
 * A drawing the model makes for the day — as data, never as markup.
 *
 * Colours are tokens that resolve to the day's palette on the client, so the
 * picture always matches the page and a raw hex value has nowhere to go.
 * Coordinates live in a 100×60 box. React renders the shapes as SVG elements,
 * which is why this can be trusted where an SVG string could not.
 */
export type ArtColour = 'a' | 'b' | 'ink' | 'wash' | 'none';
export type ArtShape =
  | { t: 'circle'; cx: number; cy: number; r: number; fill?: ArtColour; stroke?: ArtColour; sw?: number; o?: number }
  | { t: 'ellipse'; cx: number; cy: number; rx: number; ry: number; fill?: ArtColour; stroke?: ArtColour; sw?: number; o?: number }
  | { t: 'rect'; x: number; y: number; w: number; h: number; rx?: number; fill?: ArtColour; stroke?: ArtColour; sw?: number; o?: number }
  | { t: 'line'; x1: number; y1: number; x2: number; y2: number; stroke?: ArtColour; sw?: number; o?: number }
  | { t: 'path'; d: string; fill?: ArtColour; stroke?: ArtColour; sw?: number; o?: number }
  | { t: 'polygon'; points: string; fill?: ArtColour; stroke?: ArtColour; sw?: number; o?: number };

/** The shape the model is asked for, and the shape clients render. */
export interface Briefing {
  date: string;
  title: string;
  greeting: string;
  /** the day's look — a name, never a colour */
  theme: Theme;
  /** the day's own colours: two hues and a saturation, from which the client derives every tone */
  palette?: { hue: number; hue2: number; sat: number };
  /** a two- or three-word name for the look, e.g. "glacier glass" */
  mood?: string;
  /** the day's drawing; `motif` is what it depicts, kept so tomorrow's differs */
  art?: { motif: string; shapes: ArtShape[] };
  /** one thing to take in today — a concept or skill from their topics, not news */
  learn?: { title: string; body: string; url?: string; icon: IconName; topic?: string };
  /** one question for them, and — when they answered yesterday's — a reply to that */
  reflect?: { prompt: string; reply?: string };
  /** an honest sentence or two about what yesterday held */
  yesterday?: { note: string };
  /** starter prompts for the day — the "what should I work on" panel */
  suggestions?: { title: string; prompt: string; icon: IconName }[];
  /** one line of flavour under the title; different every day */
  headline?: string;
  /** the nudge, framed as something you accept */
  quest?: Quest;
  tech: BriefingItem[];
  world: BriefingItem[];
  /** set when tech/world came from the news collector's file for this date */
  newsDate?: string;
  /** ids resolve to live todos in the client; `todos` is the text fallback */
  focus: { todoIds: number[]; todos: string[]; events: string[]; note?: string };
  nudge: string;
  /** what happened to yesterday's nudge, when the model can tell */
  followUp?: string;
}
export interface BriefingItem {
  title: string;
  summary: string;
  why: string;
  url?: string;
  /** a development on something a previous briefing covered */
  followUp?: boolean;
  /** Phosphor icon name from ICONS */
  icon?: IconName;
  /** one of the model's picks out of the collected news — shown first, in full */
  highlight?: boolean;
  source?: string;
  topic?: string;
  tags?: string[];
}
export interface QuestSpec {
  title: string;
  /** one sentence naming the todo or goal it moves */
  why?: string;
  icon: IconName;
  minutes?: number;
  path?: string;
  steps?: { text: string; minutes?: number }[];
}
/** The quest, plus the ones you can swap to when it does not fit the day. */
export interface Quest extends QuestSpec {
  alternatives?: QuestSpec[];
}

const generating = new Set<string>();
const lastForced = new Map<string, number>();
const FORCE_INTERVAL_MS = 10 * 60_000;
/** A failed briefing may not be retried more often than this, from any path. */
const RETRY_INTERVAL_MS = 60 * 60_000;

/**
 * Whether a fresh attempt is allowed for this date.
 *
 * The guard has to live here, not only in the scheduler: the GET path used to
 * retry on sight of a `failed` row, and `generate()` broadcasts `briefing.failed`,
 * which every open client answered with another GET. With a fast failure — the
 * /api/ai concurrency cap rejects instantly — that was a hot loop spawning CLI
 * processes for as long as one tab stayed open.
 */
function mayRetry(row: store.BriefingRow | null): boolean {
  if (!row) return true;
  if (row.status !== 'failed') return false;
  const since = row.generated_at ?? row.started_at ?? 0;
  return Date.now() - since > RETRY_INTERVAL_MS;
}

/** How many of the collected items the model is asked to single out. */
const PICKS: Record<'tech' | 'world', number> = { tech: 5, world: 4 };

/**
 * The news half of the prompt. With the collector's file for the day, the
 * model curates: it is shown every item, numbered, and returns picks. Without
 * it (collector off, or nothing written yet), the old way: search the web —
 * but one call cannot carry fifty items, so the count is capped.
 */
function newsSection(p: BriefingPrefs, news: NewsDay | null): string {
  if (news && news.tech.length + news.world.length > 0) {
    const line = (it: NewsItem, n: string) =>
      `${n}. ${it.title}${it.source ? ` — ${it.source}` : ''}${it.url ? ` <${it.url}>` : ''}\n   ${it.summary}`;
    return `THE NEWS IS ALREADY COLLECTED for today (${news.tech.length} tech, ${news.world.length} world,
gathered by the news collector at ${new Date(news.generatedAt).toLocaleTimeString('en-GB', { timeZone: tz(), hour: '2-digit', minute: '2-digit' })}).
Do NOT search the web for news. Your job with it is to CURATE: pick the items
that matter most to this person today.

TECH:
${news.tech.map((it, i) => line(it, `T${i + 1}`)).join('\n') || '(none)'}

WORLD:
${news.world.map((it, i) => line(it, `W${i + 1}`)).join('\n') || '(none)'}

Return "picks": up to ${Math.min(PICKS.tech, news.tech.length)} tech and ${Math.min(PICKS.world, news.world.length)} world items, by number, each with
a "why" of ONE sentence written for them — what it changes for what they are
building or where they live, not a rewrite of the summary. Pick for relevance
to their goals and todos, not for size. Nothing about the moved-on subjects.
Web search is allowed only for the lesson, never for news.`;
  }
  const techCount = Math.min(p.techCount, 10);
  const worldCount = Math.min(p.worldCount, 10);
  return `Search the web for what has happened in the LAST 24-48 HOURS.

These topics belong in the TECH half:
${p.topics.filter((t) => t.half === 'tech').map((t) => '- ' + t.text).join('\n') || '- (none)'}

These topics belong in the WORLD half:
${p.topics.filter((t) => t.half === 'world').map((t) => '- ' + t.text).join('\n') || '- (none)'}
${p.preferredSources.length ? `\nLean on these sources where they cover the story: ${p.preferredSources.join(', ')}.` : ''}${
    p.blockedSources.length ? `\nNever cite these sources, and drop any item you can only source from them: ${p.blockedSources.join(', ')}.` : ''
  }

Keep two halves visibly separate: "tech" and "world".

TECH: about ${techCount} items. For each, what changed and why it matters to a technically-
minded builder — not a headline rewrite. Include the source URL.

WORLD: about ${worldCount} items${worldCount === 0 ? ' — the user has turned this half off, so return an empty list' : ', and zero is acceptable'}. Every item must be an EVENT that
happened (not commentary, not a column), attributed to a source. "why" must say
why it matters to them in practical terms — daily life, work, policy, energy,
markets, travel, where they live if "About them" says — not why it matters in
the abstract. Politics: at most 2 items, only if something actually happened.
Include a practical lane when relevant: severe weather warnings, public
holidays, tax or compliance deadlines, major outages or strikes.

Prefer fewer, sharper items over padding. On a slow day, fewer is correct. Skip
outrage, rumours, and anything you cannot attribute.`;
}

function prompt(date: string, news: NewsDay | null): string {
  const open = store.listTodos().filter((t) => !t.done);
  const finished = store.recentlyDone(30);
  const events = store.listEvents(date, localDate(2, tz()) + 'T23:59:59');
  const memory = store.recentBriefings(7).filter((b) => b.date !== date);
  const dayMs = 86_400_000;

  const todoLines = open.length
    ? open
        .map((t) => {
          const age = Math.floor((Date.now() - t.created_at) / dayMs);
          const bits = [`#${t.id}`, `[p${t.priority}]`, t.text];
          if (t.due) bits.push(`(due ${t.due}${t.due < date ? ' — OVERDUE' : ''})`);
          if (t.repeat !== 'none') bits.push(`(repeats ${t.repeat}; streak ${store.streak(t.text, t.repeat)})`);
          if (t.source === 'briefing' && age >= 3) bits.push(`(from a quest ${age} days ago — STALE: not a priority, do not build on it)`);
          else if (age >= 3) bits.push(`(open ${age} days)`);
          return '- ' + bits.join(' ');
        })
        .join('\n')
    : '- (none)';
  const doneLines = finished.length ? finished.map((t) => `- ${t.text}`).join('\n') : '- (nothing recorded)';
  const eventLines = events.length
    ? events.map((e) => `- ${e.start}${e.end ? ` → ${e.end}` : ''}: ${e.title}`).join('\n')
    : '- (none)';

  const covered: string[] = [];
  let lastNudge = '';
  for (const b of memory) {
    try {
      const prev = JSON.parse(b.payload ?? 'null') as Briefing | null;
      if (!prev) continue;
      for (const it of [...prev.tech, ...prev.world]) covered.push(`- ${b.date}: ${it.title}${it.url ? ` <${it.url}>` : ''}`);
      if (!lastNudge && prev.nudge) lastNudge = `${b.date}: ${prev.nudge}`;
    } catch {}
  }

  const p = prefs();
  const who = [p.about && `About them: ${p.about}`, p.goals && `What they are working toward: ${p.goals}`]
    .filter(Boolean)
    .join('\n');
  const notes = store.listNotes(20);
  const notesBlock = notes.length
    ? `\nSTANDING INSTRUCTIONS they gave the briefing, newest first. These override
anything older further down — todos, ratings, earlier briefings:
${notes.map((n) => `- ${n.date}: ${n.text}`).join('\n')}\n`
    : '';
  const rejected = store.questRejections(14);

  const recent = memory.slice(0, 7).map((b) => {
    try {
      return JSON.parse(b.payload ?? 'null') as Briefing | null;
    } catch {
      return null;
    }
  }).filter((x): x is Briefing => !!x);
  const recentThemes = recent.map((b) => b.theme).filter(Boolean);
  const recentHues = recent.map((b) => b.palette?.hue).filter((h): h is number => typeof h === 'number');
  const recentMotifs = recent.map((b) => b.art?.motif).filter(Boolean);
  const recentLearn = store.recentBriefings(21).flatMap((b) => {
    try {
      const t = (JSON.parse(b.payload ?? 'null') as Briefing | null)?.learn?.title;
      return t ? [t] : [];
    } catch {
      return [];
    }
  });

  const yesterday = store.dayStats(localDate(-1, tz()));
  const yLines = [
    yesterday.done.length ? `finished: ${yesterday.done.slice(0, 8).join('; ')}` : 'finished no todos',
    yesterday.quest
      ? `quest "${yesterday.quest.title}" was ${yesterday.quest.done_at ? 'FINISHED' : yesterday.quest.accepted_at ? 'accepted but not finished' : 'not taken up'}`
      : 'no quest was set',
    `read ${yesterday.reads} briefing items`,
    yesterday.learned ? 'took in the lesson' : 'did not open the lesson',
    yesterday.reflection?.answer ? `answered the reflection` : 'did not write a reflection',
  ];
  const lastReflection = store.recentReflections(3)[0];
  const heldQuest = store.getQuest(date);
  const liked = store.recentReactions(14).filter((r) => r.reaction > 0).map((r) => r.title).slice(0, 12);
  const disliked = store.recentReactions(14).filter((r) => r.reaction < 0).map((r) => r.title).slice(0, 12);

  return `You write a short morning briefing for one person. Today is ${date}.
${who ? '\n' + who + '\n' : ''}
${TONE[p.tone]}
${avoidBlock(p.avoidTopics)}${notesBlock}
${newsSection(p, news)}

${liked.length || disliked.length ? `They have been rating items. Learn from it.
${liked.length ? `MORE like these: ${liked.map((t) => `"${t}"`).join('; ')}` : ''}
${disliked.length ? `LESS like these — different angle, different subject, or drop the kind entirely: ${disliked.map((t) => `"${t}"`).join('; ')}` : ''}
` : ''}
ALREADY COVERED in earlier briefings — do NOT repeat these${news ? ' as highlights' : ''}. Only include a
topic again if there is a genuine new development, and then ${news ? 'say what changed in its "why"' : 'mark it\n"followUp": true and say what changed since'}.
Titles here are history, not taste: a subject on the moved-on list above stays out.
${covered.length ? covered.slice(0, 40).join('\n') : '- (nothing yet — this is the first briefing)'}

Their open todos (with ids):
${todoLines}

Finished in the last day:
${doneLines}

Their calendar, today through the day after tomorrow:
${eventLines}
${lastNudge ? `\nYesterday's nudge was — ${lastNudge}\nIf the finished list or the todos show what happened to it, say so in one sentence as "followUp". If nothing shows, say nothing.\n` : ''}
What YESTERDAY (${yesterday.date}) actually held, from the records:
${yLines.map((l) => '- ' + l).join('\n')}
Write "yesterday": one or two honest sentences about it in the briefing's voice.
Name real things. If it was a quiet day, say so without scolding; if the quest
was finished, say so with some warmth. Never invent a detail that is not above.
${
    lastReflection
      ? `\nOn ${lastReflection.date} they were asked "${lastReflection.prompt}" and wrote:
«${lastReflection.answer.slice(0, 800)}»
In "reflect.reply", answer that in ONE sentence — as a good coach would: notice
something specific in what they wrote, then move on. Do not quote it back.\n`
      : ''
  }
For "focus", pick the 1-3 todos that actually matter today by due date,
priority and age, and return their ids in "todoIds" (and their text in "todos").
List today's events in order. Do not invent todos or events. If a todo has been
open a long time, it is fair to say so.

End with one concrete nudge for the day — something they can act on in under an
hour that moves one of their REAL todos or goals forward, or a habit tied to
what is on the calendar. Refer to real items by name. No platitudes. Do not
invent projects they have not mentioned.

${
    p.theme.mode === 'fixed'
      ? `Set "theme" to exactly "${p.theme.fixed}".`
      : `Make today feel different from yesterday. Pick a THEME for the day from exactly
this list — vary it boldly, and do not reuse any of ${recentThemes.length ? recentThemes.join(', ') : '(none yet)'}:
${THEMES.join(', ')}`
  }

The LOOK is yours to make, new every day. Return a "palette": "hue" 0-359 and
"hue2" 0-359 (a second hue that sits well against the first), and "sat" 30-80.
Recent hues were ${recentHues.length ? recentHues.join(', ') : '(none yet)'} — pick something at least 40° away from all of them.
Name the look in "mood": two or three words, e.g. "glacier glass", "copper dawn".

Then DRAW the day. "art" is a small abstract illustration of the mood or the
headline, as a list of shapes in a 100×60 box (x 0-100, y 0-60). Allowed:
{"t":"circle","cx","cy","r"}, {"t":"ellipse","cx","cy","rx","ry"},
{"t":"rect","x","y","w","h","rx"}, {"t":"line","x1","y1","x2","y2"},
{"t":"path","d":"M … Z"}, {"t":"polygon","points":"x,y x,y …"}.
Each may carry "fill" and "stroke" — ONLY the tokens "a" (accent), "b" (second
hue), "ink" (light), "wash" (dark) or "none" — plus "sw" stroke width 0-6 and
"o" opacity 0-1. Use 10-30 shapes; layer big soft translucent shapes behind a
few crisp lines. No text. Abstract, not clip-art: think a poster, not a sticker.
Put what it depicts in "motif" (a few words). Recent motifs, do not repeat:
${recentMotifs.length ? recentMotifs.join('; ') : '(none yet)'}.

${
    p.growth.learn
      ? `LEARN: one thing worth knowing today — a concept, technique, tool or idea
from their tech topics (not a news item): "title" (under 8 words), "body" (3-5
sentences that actually teach it: what it is, why it matters, one concrete
example or gotcha), optional "url" to the best primary source, an "icon" from
the list, and "topic". Pitch it at a strong builder. Already taught, do not
repeat: ${recentLearn.length ? recentLearn.join('; ') : '(nothing yet)'}.`
      : 'Do not include "learn".'
  }

${
    p.growth.reflect
      ? `REFLECT: one question for them to answer in a few lines tonight — specific
to their goals, their todos, or something in today's briefing; never a generic
journaling prompt. Different in kind from recent ones.`
      : 'Do not include "reflect".'
  }

SUGGESTIONS: exactly 3 concrete things they could open a chat about right now —
a project idea, a fix, or a next step, each grounded in something REAL above
(an open todo, their goals, a tech item, the quest, something they finished).
Never generic ("learn a new skill"). Each is:
  "title": under 6 words, what to click (e.g. "Fix the reconnect drift"),
  "prompt": the actual first message that chat opens with — specific enough
    that Claude can start working immediately, not "help me with X",
  "icon": from the list below.
At least one should be about code/their actual projects, not just chores.

Give every tech and world item an ICON, chosen from exactly this list by name.
Pick the one that genuinely fits the story:
${ICONS.join(', ')}

Write a "headline": one short, vivid line under the title that captures the day
in the briefing's own voice. Make it specific to what is actually in today's
items — never generic, never the same shape two days running.

${
    heldQuest?.accepted_at
      ? `The quest for today is already set and ${heldQuest.done_at ? 'FINISHED' : 'accepted, with its steps in the todo list'}: "${heldQuest.title}".
Return exactly that title as the quest and do not propose a different one${heldQuest.done_at ? '; the nudge may point at what comes next' : ''}.`
      : p.quest.enabled
      ? `Turn the nudge into a "quest": a short imperative title (under 10 words), an
icon from the list, and an honest estimate in minutes — no more than ${p.quest.maxMinutes}.
Add "why": ONE sentence naming the real todo or goal it moves, so they can see
at a glance why this is today's.

Break the quest into 3-6 "steps". Each step is one concrete action a person can
start without deciding anything first — "open X and read the changelog", not
"research the topic" — with its own minute estimate. The steps must add up to
roughly the quest's total. They become real todos when accepted, so write them
as things to DO, in the order they should happen.

Also offer exactly 2 "alternatives": genuinely different quests — a different
todo or goal, or a different kind of work (one hands-on, one reading or
planning, say) — each with its own title, why, icon, minutes and steps. They
swap to one when the first does not fit the day.${
          rejected.length
            ? `\nQuests they swapped away recently — do not propose these or near-copies:\n${rejected.map((r) => `- ${r.date}: ${r.title}`).join('\n')}`
            : ''
        }`
      : 'Do not include a "quest" field; the user has turned quests off.'
  } If the quest concerns a
specific file on this machine, put its absolute path in "path" — the console
turns that into a link that opens the file. Only include "path" when you are
sure the file exists; omit it otherwise.

Return exactly this JSON shape:
{
  "title": "2-4 words, e.g. 'Wednesday morning'",
  "headline": "one vivid line, under 12 words",
  "theme": "one of: ${THEMES.join(' | ')}",
  "palette": {"hue": 210, "hue2": 40, "sat": 55},
  "mood": "two or three words",
  "art": {"motif": "what it depicts", "shapes": [{"t":"circle","cx":70,"cy":30,"r":22,"fill":"a","o":0.35}]},
  "greeting": "ONE sentence, at most 14 words",
  "yesterday": {"note": "1-2 honest sentences from the records"},
  "suggestions": [{"title": "under 6 words", "prompt": "the first message to open a chat with", "icon": "Rocket"}],
  "learn": {"title": "", "body": "3-5 sentences", "url": "", "icon": "Brain", "topic": ""},
  "reflect": {"prompt": "one specific question", "reply": "optional, 1 sentence about what they wrote yesterday"},
${
  news
    ? `  "picks": {"tech": [{"i": 1, "why": "1 sentence, for them"}], "world": [{"i": 2, "why": "1 sentence, for them"}]},`
    : `  "tech": [{"title": "", "summary": "1-2 sentences", "why": "1 sentence", "url": "", "icon": "Rocket", "followUp": false}],
  "world": [{"title": "", "summary": "1-2 sentences", "why": "1 sentence, for them", "url": "", "icon": "Globe"}],`
}
  "focus": {"todoIds": [1], "todos": ["verbatim text"], "events": ["HH:MM Title"], "note": "optional, 1 sentence"},
  "followUp": "optional, 1 sentence about yesterday's nudge",
  "quest": {"title": "imperative, under 10 words", "why": "1 sentence naming the todo or goal", "icon": "Target", "minutes": 30, "path": "/absolute/path/if/relevant", "steps": [{"text": "concrete action", "minutes": 10}], "alternatives": [{"title": "", "why": "", "icon": "Target", "minutes": 20, "steps": [{"text": "", "minutes": 5}]}]},
  "nudge": "1-2 sentences"
}`;
}

function normalise(date: string, raw: unknown, news: NewsDay | null): Briefing | null {
  const r = raw as Partial<Briefing> | null;
  if (!r || typeof r !== 'object') return null;
  const p = prefs();
  const avoid = p.avoidTopics;
  const avoided = (text: string) => !!touchesAvoided(text, avoid);
  // de-dupe against the week by URL, in case the model ignores the instruction
  // Match on a normalised URL *and* a normalised title: the same story from a
  // second outlet has a different link, and a stable hub URL would otherwise be
  // suppressed for ever.
  const seenUrls = new Set<string>();
  const seenTitles = new Set<string>();
  for (const b of store.recentBriefings(7)) {
    if (b.date === date) continue;
    try {
      const prev = JSON.parse(b.payload ?? 'null') as Briefing | null;
      for (const it of [...(prev?.tech ?? []), ...(prev?.world ?? [])]) {
        if (it.url) seenUrls.add(canonUrl(it.url));
        if (it.title) seenTitles.add(canonTitle(it.title));
      }
    } catch {}
  }
  const items = (list: unknown): BriefingItem[] =>
    Array.isArray(list)
      ? list
          .filter((i): i is BriefingItem => !!i && typeof (i as BriefingItem).title === 'string')
          .map((i) => ({
            title: String(i.title).slice(0, 200),
            summary: String(i.summary ?? '').slice(0, 600),
            why: String(i.why ?? '').slice(0, 400),
            url: typeof i.url === 'string' && /^https?:\/\//.test(i.url) ? i.url : undefined,
            followUp: i.followUp === true,
            // an unknown icon name renders as nothing, so it is dropped here
            icon: ICONS.includes(i.icon as IconName) ? (i.icon as IconName) : undefined,
          }))
          .filter((i) => i.followUp || (!(i.url && seenUrls.has(canonUrl(i.url))) && !seenTitles.has(canonTitle(i.title))))
          .filter((i) => !avoided(`${i.title} ${i.summary} ${i.why}`))
          .slice(0, MAX_ITEMS)
      : [];
  /**
   * With the collector's file, the lists ARE the file: every item survives
   * (minus the avoid-list), the model's picks come first with its own "why",
   * and the count is the user's "show in the briefing" setting.
   */
  const fromNews = (list: NewsItem[], picks: unknown, count: number): BriefingItem[] => {
    const why = new Map<number, string>();
    if (Array.isArray(picks)) {
      for (const pk of picks as { i?: unknown; why?: unknown }[]) {
        const i = Number(pk?.i);
        if (Number.isInteger(i) && i >= 1 && i <= list.length) why.set(i - 1, typeof pk?.why === 'string' ? pk.why.trim().slice(0, 400) : '');
      }
    }
    const kept: BriefingItem[] = list
      .map((it, i) => ({
        title: it.title,
        summary: it.summary,
        why: why.get(i) || it.why,
        url: it.url,
        icon: it.icon,
        source: it.source,
        topic: it.topic,
        tags: it.tags,
        highlight: why.has(i),
      }))
      .filter((it) => !avoided(`${it.title} ${it.summary} ${it.why}`));
    return [...kept.filter((it) => it.highlight), ...kept.filter((it) => !it.highlight)].slice(0, count);
  };
  const strings = (list: unknown): string[] =>
    Array.isArray(list) ? list.filter((s): s is string => typeof s === 'string').slice(0, 8) : [];
  const ids = (list: unknown): number[] =>
    Array.isArray(list) ? list.map(Number).filter((n) => Number.isInteger(n) && n > 0).slice(0, 8) : [];
  const picks = (r as { picks?: { tech?: unknown; world?: unknown } }).picks;
  const useNews = !!news && news.tech.length + news.world.length > 0;
  const tech = useNews ? fromNews(news!.tech, picks?.tech, p.techCount) : items(r.tech);
  const world = useNews ? fromNews(news!.world, picks?.world, p.worldCount) : items(r.world);
  const nudge = typeof r.nudge === 'string' ? r.nudge.slice(0, 500) : '';
  // A hollow object is worse than a failure: it stores as `ready`, the scheduler
  // then skips the day, and the dialog shows a header and a footer with nothing
  // between them until someone notices the Regenerate button.
  if (!nudge.trim() && tech.length === 0 && world.length === 0) return null;
  const num = (v: unknown, lo: number, hi: number, fallback: number) =>
    Number.isFinite(Number(v)) ? Math.min(hi, Math.max(lo, Number(v))) : fallback;
  const colour = (v: unknown): ArtColour | undefined =>
    v === 'a' || v === 'b' || v === 'ink' || v === 'wash' || v === 'none' ? v : undefined;
  const pal = r.palette as Partial<NonNullable<Briefing['palette']>> | undefined;
  const palette =
    pal && Number.isFinite(Number(pal.hue))
      ? { hue: Math.round(num(pal.hue, 0, 359, 200)), hue2: Math.round(num(pal.hue2, 0, 359, (num(pal.hue, 0, 359, 200) + 150) % 360)), sat: Math.round(num(pal.sat, 30, 80, 55)) }
      : undefined;
  // Every shape is rebuilt field by field from numbers and tokens, so nothing
  // the model wrote reaches the DOM as-is — a path's `d` is the only free-form
  // string, and it may contain only path grammar.
  const shape = (raw: unknown): ArtShape | null => {
    const o = raw as Record<string, unknown> | null;
    if (!o || typeof o !== 'object') return null;
    const paint = {
      fill: colour(o.fill),
      stroke: colour(o.stroke),
      sw: o.sw === undefined ? undefined : num(o.sw, 0, 6, 1),
      o: o.o === undefined ? undefined : num(o.o, 0, 1, 1),
    };
    const c = (k: string, lo = -20, hi = 120) => num(o[k], lo, hi, 0);
    switch (o.t) {
      case 'circle': return { t: 'circle', cx: c('cx'), cy: c('cy'), r: c('r', 0, 80), ...paint };
      case 'ellipse': return { t: 'ellipse', cx: c('cx'), cy: c('cy'), rx: c('rx', 0, 80), ry: c('ry', 0, 80), ...paint };
      case 'rect': return { t: 'rect', x: c('x'), y: c('y'), w: c('w', 0, 120), h: c('h', 0, 80), rx: o.rx === undefined ? undefined : c('rx', 0, 40), ...paint };
      case 'line': return { t: 'line', x1: c('x1'), y1: c('y1'), x2: c('x2'), y2: c('y2'), stroke: paint.stroke ?? 'ink', sw: paint.sw, o: paint.o };
      case 'path':
        return typeof o.d === 'string' && o.d.length <= 800 && /^[MmLlHhVvCcSsQqTtAaZz0-9\s,.\-+eE]+$/.test(o.d) ? { t: 'path', d: o.d, ...paint } : null;
      case 'polygon':
        return typeof o.points === 'string' && o.points.length <= 600 && /^[0-9\s,.\-]+$/.test(o.points) ? { t: 'polygon', points: o.points, ...paint } : null;
      default: return null;
    }
  };
  const artRaw = r.art as Partial<NonNullable<Briefing['art']>> | undefined;
  const shapes = Array.isArray(artRaw?.shapes) ? artRaw.shapes.map(shape).filter((x): x is ArtShape => !!x).slice(0, 48) : [];
  const art = shapes.length >= 3 ? { motif: typeof artRaw?.motif === 'string' ? artRaw.motif.slice(0, 80) : '', shapes } : undefined;
  const learnRaw = r.learn as Partial<NonNullable<Briefing['learn']>> | undefined;
  const learn =
    p.growth.learn && learnRaw && typeof learnRaw.title === 'string' && learnRaw.title.trim() && typeof learnRaw.body === 'string' && learnRaw.body.trim()
    && !avoided(`${learnRaw.title} ${learnRaw.body}`)
      ? {
          title: learnRaw.title.trim().slice(0, 90),
          body: learnRaw.body.trim().slice(0, 1200),
          url: typeof learnRaw.url === 'string' && /^https?:\/\//.test(learnRaw.url) ? learnRaw.url : undefined,
          icon: ICONS.includes(learnRaw.icon as IconName) ? (learnRaw.icon as IconName) : ('Brain' as IconName),
          topic: typeof learnRaw.topic === 'string' ? learnRaw.topic.slice(0, 60) : undefined,
        }
      : undefined;
  const reflectRaw = r.reflect as Partial<NonNullable<Briefing['reflect']>> | undefined;
  const reflect =
    p.growth.reflect && reflectRaw && typeof reflectRaw.prompt === 'string' && reflectRaw.prompt.trim()
      ? { prompt: reflectRaw.prompt.trim().slice(0, 300), reply: typeof reflectRaw.reply === 'string' && reflectRaw.reply.trim() ? reflectRaw.reply.trim().slice(0, 300) : undefined }
      : undefined;
  const yRaw = r.yesterday as Partial<NonNullable<Briefing['yesterday']>> | undefined;
  const yesterday = yRaw && typeof yRaw.note === 'string' && yRaw.note.trim() ? { note: yRaw.note.trim().slice(0, 400) } : undefined;
  const suggestions = Array.isArray(r.suggestions)
    ? (r.suggestions as unknown[])
        .filter((sg): sg is { title: string; prompt: string; icon?: string } => {
          const s = sg as { title?: unknown; prompt?: unknown };
          return !!sg && typeof s.title === 'string' && typeof s.prompt === 'string';
        })
        .map((sg) => ({
          title: sg.title.trim().slice(0, 60),
          prompt: sg.prompt.trim().slice(0, 600),
          icon: ICONS.includes(sg.icon as IconName) ? (sg.icon as IconName) : ('Rocket' as IconName),
        }))
        .filter((sg) => sg.title && sg.prompt && !avoided(`${sg.title} ${sg.prompt}`))
        .slice(0, 4)
    : [];
  /** One quest, rebuilt field by field. `undefined` when it is empty or about a moved-on subject. */
  const questOf = (raw: unknown): QuestSpec | undefined => {
    const q = raw as Partial<QuestSpec> | undefined;
    if (!q || typeof q.title !== 'string' || !q.title.trim()) return undefined;
    const stepText = Array.isArray(q.steps) ? q.steps.map((st) => (st && typeof st.text === 'string' ? st.text : '')).join(' ') : '';
    if (avoided(`${q.title} ${q.why ?? ''} ${stepText}`)) return undefined;
    return {
      title: q.title.trim().slice(0, 90),
      why: typeof q.why === 'string' && q.why.trim() ? q.why.trim().slice(0, 240) : undefined,
      icon: ICONS.includes(q.icon as IconName) ? (q.icon as IconName) : 'Target',
      minutes: Number.isFinite(Number(q.minutes)) ? Math.min(240, Math.max(5, Number(q.minutes))) : undefined,
      // The endpoint denies Read/Glob, so the model cannot actually know a
      // file exists — a link to a made-up path is worse than no link.
      path: typeof q.path === 'string' && q.path.startsWith('/') && existsSync(q.path) ? q.path.slice(0, 400) : undefined,
      steps: Array.isArray(q.steps)
        ? q.steps
            .filter((st): st is { text: string; minutes?: number } => !!st && typeof st.text === 'string' && !!st.text.trim())
            .map((st) => ({
              text: st.text.trim().slice(0, 200),
              minutes: Number.isFinite(Number(st.minutes)) ? Math.min(180, Math.max(1, Number(st.minutes))) : undefined,
            }))
            .slice(0, 8)
        : undefined,
    };
  };
  const rawQuest = r.quest as Partial<Quest> | undefined;
  const alternatives = (Array.isArray(rawQuest?.alternatives) ? rawQuest!.alternatives : []).map(questOf).filter((a): a is QuestSpec => !!a).slice(0, 3);
  let quest: Quest | undefined = questOf(rawQuest);
  // the main quest was about something they moved on from: the first alternative steps up
  if (!quest && alternatives.length) quest = alternatives.shift();
  if (quest && alternatives.length) quest = { ...quest, alternatives };
  return {
    palette,
    suggestions: suggestions.length ? suggestions : undefined,
    mood: typeof r.mood === 'string' && r.mood.trim() ? r.mood.trim().slice(0, 40) : undefined,
    art,
    learn,
    reflect,
    yesterday,
    date,
    title: typeof r.title === 'string' && r.title.trim() ? r.title.trim().slice(0, 40) : 'Your briefing',
    headline: typeof r.headline === 'string' && r.headline.trim() ? r.headline.trim().slice(0, 120) : undefined,
    // never trust a colour from the model — only a name from the list
    // the fallback must not be weekday-derived: `new Date('YYYY-MM-DD')` is UTC
    // midnight, which is the wrong weekday west of UTC
    theme:
      p.theme.mode === 'fixed'
        ? p.theme.fixed
        : THEMES.includes(r.theme as Theme)
          ? (r.theme as Theme)
          : THEMES[[...date].reduce((n, c) => n + c.charCodeAt(0), 0) % THEMES.length],
    quest,
    newsDate: useNews ? news!.date : undefined,
    greeting: typeof r.greeting === 'string' ? r.greeting.slice(0, 200) : 'Good morning.',
    tech,
    world,
    focus: {
      todoIds: ids(r.focus?.todoIds),
      todos: strings(r.focus?.todos),
      events: strings(r.focus?.events),
      note: typeof r.focus?.note === 'string' ? r.focus.note.slice(0, 300) : undefined,
    },
    followUp: typeof r.followUp === 'string' && r.followUp.trim() ? r.followUp.slice(0, 300) : undefined,
    nudge,
  };
}

/**
 * Generate today's briefing. Idempotent per date; concurrent callers share one
 * run. A forced rerun keeps the last good payload until the new one succeeds —
 * one timed-out "Regenerate" must not cost the morning's briefing.
 */
export async function generate(date = today(), force = false): Promise<store.BriefingRow> {
  const existing = store.getBriefing(date);
  if (existing?.status === 'ready' && !force) return existing;
  if (generating.has(date)) return existing ?? blank(date, 'generating');

  const keep = existing?.status === 'ready' || existing?.status === 'regenerating' ? existing.payload : null;
  generating.add(date);
  const started = Date.now();
  store.putBriefing({
    date,
    status: keep ? 'regenerating' : 'generating',
    payload: keep,
    error: null,
    generated_at: existing?.generated_at ?? null,
    started_at: started,
  });
  broadcast({ type: 'briefing.started', date });
  try {
    const p = prefs();
    // The collector runs first. If it is still running, wait for it (bounded);
    // if it is off or failed, `news` is null and the model searches on its own.
    const news = await ensureNews(date);
    const result = await askAi({
      prompt: prompt(date, news),
      web: true,
      json: true,
      allowPartial: true,   // a timeout usually still carries most of a briefing
      timeoutMs: LONG_TIMEOUT_MS,
      ...(p.model ? { model: p.model } : {}),
      ...(p.effort ? { effort: p.effort } : {}),
    });
    const briefing = normalise(date, result.json, news);
    // Salvage: if the run was cut short but what arrived still parses into a
    // usable briefing, keep it and say so rather than losing the whole call.
    if (!briefing) throw new Error(result.failure ?? 'the model did not return a briefing-shaped answer');
    const salvaged = result.failure ? `Finished early — ${result.failure}` : null;
    const row: store.BriefingRow = {
      date,
      status: 'ready',
      payload: JSON.stringify(briefing),
      error: salvaged,
      generated_at: Date.now(),
      started_at: started,
    };
    store.putBriefing(row);
    broadcast({ type: 'briefing.ready', date });
    return row;
  } catch (e: any) {
    const error = String(e?.message ?? e);
    // the last good briefing survives a failed rerun
    // Keep the last good briefing AND the time it was actually written. Pairing
    // the old generated_at with this run's started_at made durations negative
    // and "Written at" show a time that never happened.
    const row: store.BriefingRow = keep
      ? { date, status: 'ready', payload: keep, error, generated_at: existing?.generated_at ?? null, started_at: existing?.started_at ?? started }
      : { date, status: 'failed', payload: null, error, generated_at: Date.now(), started_at: started };
    store.putBriefing(row);
    broadcast({ type: 'briefing.failed', date, error });
    return row;
  } finally {
    generating.delete(date);
  }
}

function blank(date: string, status: store.BriefingRow['status']): store.BriefingRow {
  return { date, status, payload: null, error: null, generated_at: null, started_at: null };
}

/**
 * Once a minute: if it is past the configured hour and today has no briefing,
 * make one. This also covers a machine that was asleep at the hour itself.
 */
export function startBriefingScheduler(): void {
  const tick = () => {
    // the morning pipeline is opt-in: no scheduled briefing until the news collector is turned on
    if (!newsPrefs().enabled) return;
    if (localHour() < prefs().hour) return;
    const date = today();
    if (mayRetry(store.getBriefing(date))) void generate(date);
  };
  setTimeout(tick, 60_000);
  setInterval(tick, 60_000);
}

export function registerBriefingRoutes(app: FastifyInstance): void {
  /** Today's briefing — generating it on demand if the timer never got to, but never before the hour. */
  app.get('/api/briefing/today', async () => {
    const date = today();
    const row = store.getBriefing(date);
    if (row && row.status !== 'failed') return present(row);
    // A failed row is reported as-is unless its cooldown has passed — see mayRetry.
    if (row && !mayRetry(row)) return present(row);

    if (localHour() < prefs().hour) {
      // Too early. Show yesterday's if there is one, and say when today's comes.
      const yesterday = store.getBriefing(localDate(-1, tz()));
      const base = yesterday?.status === 'ready' ? yesterday : blank(date, 'generating');
      return { ...present(base), status: 'scheduled', scheduledHour: prefs().hour, today: date };
    }
    void generate(date);
    return present(store.getBriefing(date) ?? blank(date, 'generating'));
  });

  app.get('/api/briefing/settings', async () => ({ ...prefs(), themes: THEMES, sectionNames: SECTIONS }));

  app.put('/api/briefing/settings', async (req, reply) => {
    const b = (req.body ?? {}) as Record<string, unknown>;
    const current = prefs();
    const bq = (b.quest ?? {}) as Partial<BriefingPrefs['quest']>;
    const bt = (b.theme ?? {}) as Partial<BriefingPrefs['theme']>;
    const bg = (b.growth ?? {}) as Partial<BriefingPrefs['growth']>;
    const next: BriefingPrefs = {
      growth: {
        learn: typeof bg.learn === 'boolean' ? bg.learn : current.growth.learn,
        reflect: typeof bg.reflect === 'boolean' ? bg.reflect : current.growth.reflect,
      },
      topics: b.topics === undefined ? current.topics : asTopics(b.topics, current.topics).slice(0, 24),
      avoidTopics: b.avoidTopics === undefined ? current.avoidTopics : strList(b.avoidTopics, 30),
      preferredSources: b.preferredSources === undefined ? current.preferredSources : strList(b.preferredSources),
      blockedSources: b.blockedSources === undefined ? current.blockedSources : strList(b.blockedSources),
      quest: {
        enabled: typeof bq.enabled === 'boolean' ? bq.enabled : current.quest.enabled,
        maxMinutes: Number.isFinite(Number(bq.maxMinutes)) ? Math.min(240, Math.max(5, Number(bq.maxMinutes))) : current.quest.maxMinutes,
        autoTodo: typeof bq.autoTodo === 'boolean' ? bq.autoTodo : current.quest.autoTodo,
      },
      theme: {
        mode: bt.mode === 'fixed' || bt.mode === 'daily' ? bt.mode : current.theme.mode,
        fixed: THEMES.includes(bt.fixed as Theme) ? (bt.fixed as Theme) : current.theme.fixed,
      },
      sections: Array.isArray(b.sections)
        ? ((b.sections as unknown[]).filter((x): x is SectionName => SECTIONS.includes(x as SectionName)) as SectionName[])
        : current.sections,
      // a save knows every section that exists today; hiding one is now a choice
      sectionsKnown: [...SECTIONS],
      model: typeof b.model === 'string' ? b.model.slice(0, 40) : current.model,
      effort: typeof b.effort === 'string' ? b.effort.slice(0, 20) : current.effort,
      about: typeof b.about === 'string' ? b.about.slice(0, 1500) : current.about,
      goals: typeof b.goals === 'string' ? b.goals.slice(0, 1500) : current.goals,
      hour: Number.isInteger(b.hour) ? Math.min(23, Math.max(0, b.hour as number)) : current.hour,
      timezone: typeof b.timezone === 'string' ? b.timezone.slice(0, 60) : current.timezone,
      tone: (['plain', 'warm', 'blunt', 'playful'] as const).includes(b.tone as 'plain') ? (b.tone as BriefingPrefs['tone']) : current.tone,
      techCount: Number.isInteger(b.techCount) ? Math.min(MAX_ITEMS, Math.max(1, b.techCount as number)) : current.techCount,
      worldCount: Number.isInteger(b.worldCount) ? Math.min(MAX_ITEMS, Math.max(0, b.worldCount as number)) : current.worldCount,
      autoOpen: typeof b.autoOpen === 'boolean' ? b.autoOpen : current.autoOpen,
    };
    if (!next.topics.length) return reply.code(400).send({ error: 'keep at least one topic' });
    if (!next.sections.length) next.sections = [...SECTIONS];
    store.setPref('briefing', next);
    broadcast({ type: 'briefing.settings' });
    return next;
  });

  /** Mark one item read, or unread. */
  app.post('/api/briefing/read', async (req, reply) => {
    const b = (req.body ?? {}) as { item?: string; read?: boolean; date?: string };
    if (typeof b.item !== 'string' || !b.item) return reply.code(400).send({ error: 'item is required' });
    const date = typeof b.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(b.date) ? b.date : today();
    store.markRead(date, b.item, b.read !== false);
    broadcast({ type: 'briefing.read', date });
    return { read: store.readItems(date) };
  });

  /** Remember which chat an item was discussed in — a link, not a one-shot launch. */
  app.post('/api/briefing/link', async (req, reply) => {
    const b = (req.body ?? {}) as { item?: string; chatId?: string; date?: string };
    if (typeof b.item !== 'string' || !b.item || typeof b.chatId !== 'string' || !b.chatId) {
      return reply.code(400).send({ error: 'item and chatId are required' });
    }
    const date = typeof b.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(b.date) ? b.date : today();
    store.linkChat(date, b.item, b.chatId);
    broadcast({ type: 'briefing.read', date });
    return { links: store.itemLinks(date) };
  });

  /**
   * "Tell the briefing": a standing instruction, dated, fed to every prompt
   * from now on. This is the channel that was missing — a chat cannot reach
   * the briefing, and a settings field is not where "I moved on from X" goes.
   */
  app.post('/api/briefing/notes', async (req, reply) => {
    const b = (req.body ?? {}) as { text?: string };
    const text = typeof b.text === 'string' ? b.text.trim().slice(0, 500) : '';
    if (!text) return reply.code(400).send({ error: 'text is required' });
    const note = store.addNote(today(), text);
    broadcast({ type: 'briefing.read', date: today() });
    return { note, notes: store.listNotes(20) };
  });
  app.delete('/api/briefing/notes/:id', async (req, reply) => {
    const id = Number((req.params as { id?: string }).id);
    if (!Number.isInteger(id) || id <= 0) return reply.code(400).send({ error: 'bad id' });
    if (!store.deleteNote(id)) return reply.code(404).send({ error: 'no such note' });
    broadcast({ type: 'briefing.read', date: today() });
    return { notes: store.listNotes(20) };
  });

  /**
   * Swap the quest for one of the alternatives the model offered. The rejected
   * title is remembered so tomorrow's briefing does not propose it again. Only
   * before the quest is started: an accepted quest's steps are already todos.
   */
  app.post('/api/briefing/quest/swap', async (req, reply) => {
    const b = (req.body ?? {}) as { title?: string };
    const date = today();
    const row = store.getBriefing(date);
    let brief: Briefing | null = null;
    try {
      brief = row?.payload ? (JSON.parse(row.payload) as Briefing) : null;
    } catch {}
    if (!row || !brief?.quest) return reply.code(400).send({ error: 'there is no quest today' });
    const held = store.getQuest(date);
    if (held?.accepted_at) return reply.code(409).send({ error: 'the quest is already started — un-start it first' });
    const alternatives = brief.quest.alternatives ?? [];
    if (!alternatives.length) return reply.code(409).send({ error: 'no other quest to offer today — regenerate the briefing for a fresh one' });
    // pick the named alternative, or the next one
    const idx = Math.max(0, alternatives.findIndex((a) => a.title === b.title));
    const next = alternatives[idx];
    const { alternatives: _drop, ...current } = brief.quest;
    store.addQuestRejection(date, current.title);
    const rest = [...alternatives.slice(0, idx), ...alternatives.slice(idx + 1), current];
    // the nudge was written for the quest being swapped away; the new one carries its own "why"
    brief = { ...brief, nudge: '', quest: { ...next, alternatives: rest } };
    store.putBriefing({ ...row, payload: JSON.stringify(brief) });
    if (held) store.setQuest(date, next.title, {});
    broadcast({ type: 'briefing.quest', date });
    return present(store.getBriefing(date)!);
  });

  /** Accept or finish today's quest — the day-by-day part. */
  app.post('/api/briefing/quest', async (req, reply) => {
    const b = (req.body ?? {}) as { title?: string; accepted?: boolean; done?: boolean };
    const date = today();
    const existing = store.getQuest(date);
    let title = typeof b.title === 'string' && b.title.trim() ? b.title.trim().slice(0, 200) : existing?.title;
    // an accepted quest is not renamed by a later briefing's suggestion
    if (existing?.accepted_at && title !== existing.title) title = existing.title;
    if (!title) return reply.code(400).send({ error: 'no quest to update' });
    const row = store.setQuest(date, title, { accepted: b.accepted, done: b.done });

    // Putting it back takes the steps back out: an un-started quest with its
    // steps still in the todo list would feed tomorrow's prompt as open work.
    if (b.accepted === false) {
      const parent = store.listTodos().find((t) => t.source === 'briefing' && t.text === title && !t.step_of && !t.done);
      if (parent) {
        for (const st of store.stepsOf(parent.id)) if (!st.done) store.deleteTodo(st.id);
        if (!store.stepsOf(parent.id).length) store.deleteTodo(parent.id);
        broadcast({ type: 'planner.changed', kind: 'todos' });
      }
    }

    // Accepting is the moment a suggestion becomes work: the quest lands in the
    // todo list as a parent, and its steps as children you can tick one by one.
    if (b.accepted === true) {
      const already = store.listTodos().find((t) => t.source === 'briefing' && t.text === title && !t.step_of);
      const parent = already ?? store.addTodo({ text: title, due: date, priority: 2, source: 'briefing' });
      const steps = (JSON.parse(store.getBriefing(date)?.payload ?? 'null') as Briefing | null)?.quest?.steps ?? [];
      if (steps.length && !store.stepsOf(parent.id).length) store.setSteps(parent.id, steps, date);
      broadcast({ type: 'planner.changed', kind: 'todos' });
    }
    broadcast({ type: 'briefing.quest', date });
    return { quest: row, ...store.questStreak(date) };
  });

  /** What you write back. The prompt is stored with it so the pair survives a regenerate. */
  app.post('/api/briefing/reflect', async (req, reply) => {
    const b = (req.body ?? {}) as { answer?: string };
    if (typeof b.answer !== 'string') return reply.code(400).send({ error: 'answer is required' });
    const date = today();
    let promptText = '';
    try {
      promptText = (JSON.parse(store.getBriefing(date)?.payload ?? 'null') as Briefing | null)?.reflect?.prompt ?? '';
    } catch {}
    const existing = store.getReflection(date);
    const row = store.setReflection(date, promptText || existing?.prompt || 'Reflection', b.answer.trim().slice(0, 4000));
    broadcast({ type: 'briefing.read', date });
    return { reflection: row, progress: store.progress(date) };
  });

  /** "More like this" / "less like this" — the taste the next briefing is written to. */
  app.post('/api/briefing/react', async (req, reply) => {
    const b = (req.body ?? {}) as { item?: string; title?: string; reaction?: number; date?: string };
    if (typeof b.item !== 'string' || !b.item || typeof b.title !== 'string') return reply.code(400).send({ error: 'item and title are required' });
    const reaction = b.reaction === 1 ? 1 : b.reaction === -1 ? -1 : 0;
    const date = typeof b.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(b.date) ? b.date : today();
    store.setReaction(date, b.item, b.title.slice(0, 200), reaction);
    broadcast({ type: 'briefing.read', date });
    return { reactions: store.reactions(date) };
  });

  /** The rear-view mirror: what was written, and which quests were finished. */
  app.get('/api/briefing/history', async (req) => {
    const days = Math.min(120, Math.max(7, Number((req.query as { days?: string })?.days) || 30));
    const rows = store.briefingHistory(days);
    return {
      days,
      entries: rows.map((r) => {
        let brief: Briefing | null = null;
        try {
          brief = r.payload ? (JSON.parse(r.payload) as Briefing) : null;
        } catch {}
        return {
          date: r.date,
          title: brief?.title ?? null,
          headline: brief?.headline ?? null,
          theme: brief?.theme ?? null,
          items: (brief?.tech.length ?? 0) + (brief?.world.length ?? 0),
          read: store.readItems(r.date).length,
          quest: store.getQuest(r.date),
        };
      }),
      ...store.questStreak(today()),
      progress: store.progress(today()),
    };
  });

  /** Force a rerun. Rate-limited: each one is a model call with web search. */
  app.post('/api/briefing/regenerate', async (_req, reply) => {
    const date = today();
    const last = lastForced.get(date) ?? 0;
    const wait = FORCE_INTERVAL_MS - (Date.now() - last);
    if (wait > 0) {
      return reply.code(429).send({
        ...present(store.getBriefing(date) ?? blank(date, 'generating')),
        error: `Regenerated ${Math.ceil((Date.now() - last) / 60_000)} min ago — try again in ${Math.ceil(wait / 60_000)} min.`,
      });
    }
    lastForced.set(date, Date.now());
    // Kick it off and answer now. The run can take minutes; the socket delivers
    // briefing.ready when it lands, so nothing has to hold a request open.
    void generate(date, true);
    return present(store.getBriefing(date) ?? blank(date, 'generating'));
  });
}

export interface BriefingView {
  date: string;
  status: store.BriefingRow['status'] | 'scheduled';
  briefing: Briefing | null;
  error: string | null;
  generatedAt: number | null;
  startedAt: number | null;
  scheduledHour?: number;
  /** when `status` is scheduled and the payload is yesterday's, this is today's date */
  today?: string;
  /** item keys already read */
  read: string[];
  /** item key -> the chat it was discussed in */
  links: Record<string, string>;
  quest: store.QuestRow | null;
  /** consecutive days a quest was finished, and how many in the last 30 */
  streak: number;
  done30: number;
  /** what you wrote back today, if anything */
  reflection: store.ReflectionRow | null;
  /** item key -> 1 (more like this) | -1 (less) */
  reactions: Record<string, 1 | -1>;
  /** points, level and badges — computed from the tables, never stored */
  progress: store.Progress;
  /** the day before, from the records, for the "yesterday" panel */
  yesterday: store.DayStats;
  /** standing instructions, newest first */
  notes: store.NoteRow[];
  /** title slug → id in the reading list, for this day's items */
  saved: Record<string, number>;
  /** when the items came from the collector: the day and how much it gathered */
  news: { date: string; tech: number; world: number; enabled: boolean; hour: number } | null;
}

function present(row: store.BriefingRow): BriefingView {
  let briefing: Briefing | null = null;
  try {
    briefing = row.payload ? (JSON.parse(row.payload) as Briefing) : null;
  } catch {}
  const quest = store.getQuest(row.date);
  // A quest you accepted is a commitment: its steps are todos and, once done,
  // its credit is earned. A rewrite that proposed something else used to win,
  // and the Done button then sat on the wrong title. The held quest wins here,
  // whatever the payload says. Its steps come from the live todos in the client.
  if (briefing && quest?.accepted_at && briefing.quest?.title !== quest.title) {
    briefing = { ...briefing, quest: { title: quest.title, icon: briefing.quest?.icon ?? 'Target' } };
  }
  return {
    date: row.date,
    status: row.status,
    briefing,
    error: row.error,
    generatedAt: row.generated_at,
    startedAt: row.started_at,
    read: store.readItems(row.date),
    links: store.itemLinks(row.date),
    quest,
    ...store.questStreak(today()),
    reflection: store.getReflection(row.date),
    reactions: store.reactions(row.date),
    progress: store.progress(today()),
    yesterday: store.dayStats(localDate(-1, tz())),
    notes: store.listNotes(20),
    saved: store.savedKeys(row.date),
    news: newsSummary(briefing?.newsDate),
  };
}

function newsSummary(date: string | undefined): BriefingView['news'] {
  const np = newsPrefs();
  if (!date) return null;
  const run = store.getNewsRun(date);
  return { date, tech: run?.tech_count ?? 0, world: run?.world_count ?? 0, enabled: np.enabled, hour: np.hour };
}
