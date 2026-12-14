/**
 * The news collector: a scheduled agent that gathers the day's news into one
 * markdown file per day, so the briefing can curate instead of search.
 *
 * Why it is separate from the briefing: one model call with web search cannot
 * carry fifty items a half — it times out, or pads. So the collector runs one
 * call per topic lane (two lanes at a time, sequential within a half so each
 * call sees what the earlier ones already found), dedupes by URL and title,
 * and writes `<dir>/YYYY-MM-DD.md` for people and `.json` for code. The
 * briefing, scheduled later, reads the JSON and picks its highlights.
 *
 * Runs on a timer with catch-up semantics, like the briefing: if the machine
 * slept through the hour, the first tick after waking runs it. It can also be
 * asked for by hand (POST /api/news/collect) — which is what the "Collect now"
 * button does.
 */
import { existsSync, promises as fs, mkdirSync, statSync } from 'node:fs';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { askAi, AiBusyError } from './ai.js';
import { config } from './config.js';
import * as store from './db.js';
import { broadcast } from './ws.js';
import {
  prefs as briefingPrefs, asTopics, avoidBlock, canonTitle, canonUrl, ICONS, itemKey, localHour, MAX_ITEMS, slugOf, today, touchesAvoided, tz,
  type Half, type IconName, type Topic,
} from './briefprefs.js';

export interface NewsItem {
  title: string;
  summary: string;
  why: string;
  url?: string;
  source?: string;
  /** the lane that found it */
  topic?: string;
  tags?: string[];
  icon?: IconName;
  half: Half;
}
export interface NewsDay {
  date: string;
  generatedAt: number;
  tech: NewsItem[];
  world: NewsItem[];
}
export interface LaneLog {
  half: Half;
  topics: string[];
  want: number;
  /** items the model returned, and how many survived normalising + dedupe */
  got: number;
  kept: number;
  ms: number;
  error?: string;
}

export interface NewsPrefs {
  enabled: boolean;
  /** server-local hour, in the briefing's timezone */
  hour: number;
  techCount: number;
  worldCount: number;
  /** true = the briefing's topic list; false = its own list below */
  useBriefingTopics: boolean;
  topics: Topic[];
  /** the editable part of every lane prompt */
  instructions: string;
  /** '' means the console default */
  model: string;
  effort: string;
}

/**
 * The part of the prompt the user can rewrite. The output contract (JSON shape,
 * icon list, exclusions) is appended by code and cannot be edited, so a rewrite
 * can change what is collected but never break parsing.
 */
export const DEFAULT_INSTRUCTIONS = `Prefer primary sources: the announcement, the paper, the filing, the changelog — over a write-up about it.
Every item must be something that HAPPENED, not a column, a listicle or a prediction.
Skip outrage, rumours, sponsored content and anything you cannot attribute.
If two outlets carry the same story, keep one item and cite the better source.
Small but real beats big but vague: a release note that changes how something works outranks a funding round.`;

const generating = new Map<string, Promise<store.NewsRunRow>>();
const lastForced = new Map<string, number>();
const FORCE_INTERVAL_MS = 10 * 60_000;
const RETRY_INTERVAL_MS = 60 * 60_000;
/** A `running` row older than this with no in-memory run behind it was left by a crash. */
const STALE_RUN_MS = 90 * 60_000;
/** Each lane is one web-search call; a lane past this is stuck, not slow. */
const LANE_TIMEOUT_MS = 6 * 60_000;
/** The most items one call is asked for. Past this the model pads or truncates. */
const MAX_PER_CALL = 12;
/**
 * A usage-limited request comes back as prose, not an error, so the lane
 * "succeeds" with nothing in it. Retrying spends another call on the same wall
 * and every later lane hits it too — so a match stops the whole run, and the
 * next one tops the day up instead of starting over.
 */
const LIMIT_RE = /\b(session|usage|rate)\s+limit\b|\blimit (reached|exceeded)\b|quota exceeded/i;
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

export function newsPrefs(): NewsPrefs {
  const saved = store.getPref<Partial<NewsPrefs>>('news', {});
  const count = (v: unknown, fallback: number, lo: number) =>
    Number.isInteger(v) ? Math.min(MAX_ITEMS, Math.max(lo, v as number)) : fallback;
  return {
    // opt-in: a fresh install never spends model quota on a schedule until the owner turns it on
    enabled: saved.enabled === true,
    hour: Number.isInteger(saved.hour) ? Math.min(23, Math.max(0, saved.hour as number)) : config.news.hour,
    techCount: count(saved.techCount, 20, 1),
    worldCount: count(saved.worldCount, 20, 0),
    useBriefingTopics: saved.useBriefingTopics !== false,
    topics: asTopics(saved.topics, []),
    instructions: typeof saved.instructions === 'string' && saved.instructions.trim() ? saved.instructions.slice(0, 4000) : DEFAULT_INSTRUCTIONS,
    model: typeof saved.model === 'string' ? saved.model : '',
    effort: typeof saved.effort === 'string' ? saved.effort : '',
  };
}

/** The topics a run actually uses: the briefing's unless the collector has its own. */
export function effectiveTopics(p: NewsPrefs = newsPrefs()): Topic[] {
  if (p.useBriefingTopics || !p.topics.length) return briefingPrefs().topics;
  return p.topics;
}

export const newsDir = (): string => config.news.dir;
export const mdPath = (date: string): string => path.join(newsDir(), `${date}.md`);
export const jsonPath = (date: string): string => path.join(newsDir(), `${date}.json`);

/** The day's items, from the JSON sidecar. `null` when the collector never wrote that day. */
export async function readNewsDay(date: string): Promise<NewsDay | null> {
  try {
    const raw = JSON.parse(await fs.readFile(jsonPath(date), 'utf8')) as Partial<NewsDay>;
    if (!raw || raw.date !== date) return null;
    const items = (list: unknown, half: Half): NewsItem[] =>
      Array.isArray(list) ? list.filter((i): i is NewsItem => !!i && typeof (i as NewsItem).title === 'string').map((i) => ({ ...i, half })) : [];
    return { date, generatedAt: Number(raw.generatedAt) || 0, tech: items(raw.tech, 'tech'), world: items(raw.world, 'world') };
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// planning: which calls to make
// ---------------------------------------------------------------------------
interface Lane {
  half: Half;
  topics: string[];
  want: number;
}

/**
 * Spread a half's count over its topics. Few items: one call carrying every
 * topic. Many items: a call per topic, and a topic that needs more than one
 * call can carry gets a second pass that is told what the first one found.
 */
export function planLanes(topics: Topic[], half: Half, count: number): Lane[] {
  const ts = topics.filter((t) => t.half === half).map((t) => t.text);
  if (!ts.length || count <= 0) return [];
  const callsNeeded = Math.max(1, Math.ceil(count / MAX_PER_CALL));
  const lanes: Lane[] = [];
  if (callsNeeded < ts.length) {
    // group topics round-robin into `callsNeeded` lanes
    const groups: string[][] = Array.from({ length: callsNeeded }, () => []);
    ts.forEach((t, i) => groups[i % callsNeeded].push(t));
    const per = Math.ceil(count / callsNeeded);
    for (const g of groups) lanes.push({ half, topics: g, want: per });
    return lanes;
  }
  // a topic that needs more than one call gets equal passes — 13 is 7 + 6,
  // not 12 + 1, because a lane asked for one item is a whole search for nothing
  const per = Math.ceil(count / ts.length);
  const passes = Math.ceil(per / MAX_PER_CALL);
  for (const t of ts) {
    const base = Math.floor(per / passes);
    let extra = per - base * passes;
    for (let k = 0; k < passes; k += 1) {
      lanes.push({ half, topics: [t], want: base + (extra > 0 ? 1 : 0) });
      extra -= 1;
    }
  }
  return lanes;
}

// ---------------------------------------------------------------------------
// the prompt
// ---------------------------------------------------------------------------
const ANGLE: Record<Half, string> = {
  tech: `This is for the TECH half of their day. For each item say what changed and why
it matters to a technically-minded builder — not a headline rewrite.`,
  world: `This is for the WORLD half of their day. Every item must be an EVENT that
happened, attributed to a source. "why" must say why it matters to them in
practical terms — daily life, work, policy, energy, markets, travel, where they
live if the profile above says — not why it matters in the abstract. Politics
only if something actually happened. Include a practical lane when relevant:
severe weather warnings, public holidays, tax or compliance deadlines, major
outages or strikes.`,
};

export function lanePrompt(date: string, lane: Lane, exclude: string[], p: NewsPrefs = newsPrefs()): string {
  const bp = briefingPrefs();
  const sources = [
    bp.preferredSources.length ? `Lean on these sources where they cover the story: ${bp.preferredSources.join(', ')}.` : '',
    bp.blockedSources.length ? `Never cite these sources, and drop any item you can only source from them: ${bp.blockedSources.join(', ')}.` : '',
  ]
    .filter(Boolean)
    .join('\n');
  // ask for a little more than needed: dedupe and the avoid-list take some back
  const ask = Math.min(MAX_PER_CALL + 3, lane.want + 2);
  return `You are a news collector working for one person. Today is ${date}${bp.timezone ? ` (${bp.timezone})` : ''}.
${bp.about ? `About them: ${bp.about}\n` : ''}
Search the web for what has happened in the LAST 24-48 HOURS and collect up to ${ask} distinct items about:
${lane.topics.map((t) => '- ' + t).join('\n')}

${ANGLE[lane.half]}

${p.instructions.trim()}
${sources ? '\n' + sources + '\n' : ''}${avoidBlock(bp.avoidTopics)}${
    exclude.length
      ? `\nALREADY COLLECTED TODAY — do not repeat these stories. A genuinely new development on one is fine; then say what changed:\n${exclude.map((t) => '- ' + t).join('\n')}\n`
      : ''
  }
Every item needs a real source URL you actually found. Skip anything you cannot
attribute. Fewer, sharper items beat padding; on a slow day, return fewer.

Give every item an ICON, chosen from exactly this list by name:
${ICONS.join(', ')}

Return exactly this JSON shape:
{"items":[{"title":"","summary":"1-2 sentences","why":"1 sentence","url":"https://…","source":"outlet name","tags":["up to 3 short tags"],"icon":"Rocket"}]}`;
}

// ---------------------------------------------------------------------------
// normalising what comes back
// ---------------------------------------------------------------------------
function normaliseItems(raw: unknown, lane: Lane, avoid: string[]): NewsItem[] {
  const list = Array.isArray(raw) ? raw : Array.isArray((raw as { items?: unknown })?.items) ? (raw as { items: unknown[] }).items : [];
  const out: NewsItem[] = [];
  for (const i of list as Partial<NewsItem>[]) {
    if (!i || typeof i.title !== 'string' || !i.title.trim()) continue;
    const title = i.title.trim().slice(0, 200);
    const summary = String(i.summary ?? '').trim().slice(0, 600);
    const why = String(i.why ?? '').trim().slice(0, 400);
    if (touchesAvoided(`${title} ${summary} ${why}`, avoid)) continue;
    out.push({
      title,
      summary,
      why,
      url: typeof i.url === 'string' && /^https?:\/\//.test(i.url) ? i.url.slice(0, 500) : undefined,
      source: typeof i.source === 'string' && i.source.trim() ? i.source.trim().slice(0, 80) : undefined,
      topic: lane.topics.length === 1 ? lane.topics[0] : typeof i.topic === 'string' ? i.topic.slice(0, 80) : undefined,
      tags: Array.isArray(i.tags) ? i.tags.filter((t): t is string => typeof t === 'string' && !!t.trim()).map((t) => t.trim().slice(0, 30)).slice(0, 4) : undefined,
      icon: ICONS.includes(i.icon as IconName) ? (i.icon as IconName) : undefined,
      half: lane.half,
    });
  }
  return out;
}

/** Recent days' URLs, so a story the collector already filed does not come back tomorrow as new. */
async function recentUrls(date: string, days = 3): Promise<Set<string>> {
  const seen = new Set<string>();
  for (let back = 1; back <= days; back += 1) {
    const d = new Date(date + 'T12:00:00');
    d.setDate(d.getDate() - back);
    const day = await readNewsDay(d.toISOString().slice(0, 10));
    for (const it of [...(day?.tech ?? []), ...(day?.world ?? [])]) if (it.url) seen.add(canonUrl(it.url));
  }
  return seen;
}

// ---------------------------------------------------------------------------
// the files
// ---------------------------------------------------------------------------
function dateHeading(date: string): string {
  return new Date(date + 'T12:00:00').toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
}

export function renderMarkdown(day: NewsDay, lanes: LaneLog[]): string {
  const when = new Date(day.generatedAt).toLocaleString('en-GB', { timeZone: tz(), hour12: false });
  const section = (title: string, items: NewsItem[]) => {
    if (!items.length) return `## ${title}\n\n_Nothing collected._\n`;
    return (
      `## ${title}\n\n` +
      items
        .map((it, i) => {
          const head = it.url ? `[${it.title}](${it.url})` : it.title;
          const meta = [it.source, it.topic, ...(it.tags ?? []).map((t) => `#${t.replace(/\s+/g, '-')}`)].filter(Boolean).join(' · ');
          return `### ${i + 1}. ${head}\n${meta ? `_${meta}_\n\n` : '\n'}${it.summary}\n\n**Why it matters:** ${it.why}\n`;
        })
        .join('\n')
    );
  };
  const topics = [...new Set(lanes.flatMap((l) => l.topics))];
  return `---
date: ${day.date}
generated: ${new Date(day.generatedAt).toISOString()}
tech: ${day.tech.length}
world: ${day.world.length}
topics: ${topics.join('; ')}
---

# News for ${dateHeading(day.date)}

Collected at ${when} by the news collector — ${day.tech.length} tech, ${day.world.length} world.

${section('Tech', day.tech)}
${section('World', day.world)}`;
}

async function writeDay(day: NewsDay, lanes: LaneLog[]): Promise<void> {
  mkdirSync(newsDir(), { recursive: true });
  // JSON first: it is what the UI and the briefing read, and a half-written
  // markdown file is still readable by a person.
  await fs.writeFile(jsonPath(day.date), JSON.stringify({ ...day, lanes }, null, 2));
  await fs.writeFile(mdPath(day.date), renderMarkdown(day, lanes));
}

// ---------------------------------------------------------------------------
// collecting
// ---------------------------------------------------------------------------
function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

/**
 * Run the day. Idempotent per date; concurrent callers share one run. A forced
 * rerun overwrites the day's files only once the new run has something.
 */
export function collect(date = today(), force = false): Promise<store.NewsRunRow> {
  const existing = store.getNewsRun(date);
  const inflight = generating.get(date);
  if (inflight) return inflight;
  if (existing?.status === 'ready' && !force) return Promise.resolve(existing);
  const run = runCollection(date).finally(() => generating.delete(date));
  generating.set(date, run);
  return run;
}

async function runCollection(date: string): Promise<store.NewsRunRow> {
  const started = Date.now();
  const p = newsPrefs();
  const bp = briefingPrefs();
  const topics = effectiveTopics(p);
  const row: store.NewsRunRow = { date, status: 'running', started_at: started, finished_at: null, tech_count: 0, world_count: 0, error: null, log: null };
  store.putNewsRun(row);
  broadcast({ type: 'news.started', date });

  const logs: LaneLog[] = [];
  const seenUrls = await recentUrls(date);
  const seenTitles = new Set<string>();
  const found: Record<Half, NewsItem[]> = { tech: [], world: [] };

  /**
   * A run cut short by the session limit leaves a partial file. Collecting
   * again then TOPS UP: the day is seeded from disk, so a half that is
   * already full is skipped and nothing gathered is thrown away. A re-run
   * over a day that finished cleanly still starts fresh — that is someone
   * asking for different news, not more of it.
   */
  const prior = store.getNewsRun(date);
  const resuming = !!prior && (prior.status === 'failed' || LIMIT_RE.test(prior.error ?? ''));
  if (resuming) {
    const already = await readNewsDay(date);
    for (const half of ['tech', 'world'] as Half[]) {
      for (const it of already?.[half] ?? []) {
        found[half].push(it);
        if (it.url) seenUrls.add(canonUrl(it.url));
        seenTitles.add(canonTitle(it.title));
      }
    }
  }
  /** set when a lane comes back limited — the remaining lanes would only repeat it */
  let limited = false;

  const runHalf = async (half: Half, count: number) => {
    const lanes = planLanes(topics, half, count);
    // a resumed run skips a half that already has what it asked for
    if (found[half].length >= count) return;
    for (const lane of lanes) {
      if (limited) return;
      const exclude = [...found.tech, ...found.world].map((i) => i.title);
      const t0 = Date.now();
      const log: LaneLog = { half, topics: lane.topics, want: lane.want, got: 0, kept: 0, ms: 0 };
      logs.push(log);
      try {
        let result;
        for (let attempt = 0; ; attempt += 1) {
          try {
            result = await askAi({
              prompt: lanePrompt(date, lane, exclude, p),
              web: true,
              json: true,
              allowPartial: true,
              timeoutMs: LANE_TIMEOUT_MS,
              ...(p.model ? { model: p.model } : {}),
              ...(p.effort ? { effort: p.effort } : {}),
            });
            break;
          } catch (e) {
            // the endpoint's concurrency cap is shared with the rest of the console
            if (e instanceof AiBusyError && attempt < 3) {
              await sleep(30_000);
              continue;
            }
            throw e;
          }
        }
        let items = normaliseItems(result.json, lane, bp.avoidTopics);
        // A limited answer is prose, not JSON. Stop the run rather than spend
        // a retry, and every later lane, on the same wall.
        if (!items.length && LIMIT_RE.test(result.text)) {
          limited = true;
          log.error = 'the Claude session limit was hit';
          return;
        }
        // An empty answer with no failure is the model not returning JSON at
        // all (it happens a few percent of the time). One more try is cheap
        // next to losing a whole topic for the day.
        if (!items.length && !result.failure) {
          const again = await askAi({
            prompt: lanePrompt(date, lane, exclude, p),
            web: true,
            json: true,
            allowPartial: true,
            timeoutMs: LANE_TIMEOUT_MS,
            ...(p.model ? { model: p.model } : {}),
            ...(p.effort ? { effort: p.effort } : {}),
          });
          items = normaliseItems(again.json, lane, bp.avoidTopics);
          if (!items.length && LIMIT_RE.test(again.text)) {
            limited = true;
            log.error = 'the Claude session limit was hit';
            return;
          }
          if (!items.length) log.error = again.failure ?? `no items in the answer, twice (${(again.text || result.text).slice(0, 120).replace(/\s+/g, ' ')})`;
        }
        log.got = items.length;
        if (result.failure && !items.length) log.error = result.failure;
        for (const it of items) {
          const u = it.url ? canonUrl(it.url) : null;
          const t = canonTitle(it.title);
          if ((u && seenUrls.has(u)) || seenTitles.has(t)) continue;
          if (u) seenUrls.add(u);
          seenTitles.add(t);
          found[half].push(it);
          log.kept += 1;
        }
      } catch (e: any) {
        log.error = String(e?.message ?? e);
      } finally {
        log.ms = Date.now() - t0;
      }
      // the half already has what it asked for: the remaining lanes are padding
      if (found[half].length >= count) break;
    }
    found[half] = found[half].slice(0, count);
  };

  // the two halves in parallel — that is two of the endpoint's three slots
  await Promise.all([runHalf('tech', p.techCount), runHalf('world', p.worldCount)]);

  const day: NewsDay = { date, generatedAt: Date.now(), tech: found.tech, world: found.world };
  const total = day.tech.length + day.world.length;
  const failures = logs.filter((l) => l.error).length;
  if (total === 0) {
    const error = limited
      ? 'stopped before anything was collected — the Claude session limit was hit. Collect again once it resets.'
      : failures
        ? `every lane failed — ${logs.find((l) => l.error)?.error}`
        : 'the model returned no usable items';
    const failed: store.NewsRunRow = { ...row, status: 'failed', finished_at: Date.now(), error, log: JSON.stringify(logs) };
    store.putNewsRun(failed);
    broadcast({ type: 'news.failed', date, error });
    return failed;
  }
  try {
    await writeDay(day, logs);
  } catch (e: any) {
    const error = `could not write ${mdPath(date)}: ${String(e?.message ?? e)}`;
    const failed: store.NewsRunRow = { ...row, status: 'failed', finished_at: Date.now(), error, log: JSON.stringify(logs) };
    store.putNewsRun(failed);
    broadcast({ type: 'news.failed', date, error });
    return failed;
  }
  const done: store.NewsRunRow = {
    ...row,
    status: 'ready',
    finished_at: Date.now(),
    tech_count: day.tech.length,
    world_count: day.world.length,
    error: limited
      ? `stopped early — the Claude session limit was hit after ${logs.filter((l) => !l.error).length} of ${logs.length} searches. Collect again once it resets and this day tops up.`
      : failures
        ? `${failures} of ${logs.length} lanes failed`
        : null,
    log: JSON.stringify(logs),
  };
  store.putNewsRun(done);
  broadcast({ type: 'news.ready', date });
  return done;
}

/**
 * What the briefing calls: the day's news, collecting it first if the collector
 * is on, it is past its hour, and nothing has been written yet. Waits for a run
 * in flight (bounded — a briefing that never comes is worse than one without
 * highlights). Off, or before the hour: whatever is on disk, usually nothing.
 */
export async function ensureNews(date: string, maxWaitMs = 25 * 60_000): Promise<NewsDay | null> {
  const p = newsPrefs();
  if (p.enabled && date === today() && localHour() >= p.hour) {
    const run = store.getNewsRun(date);
    if (!run || run.status === 'running' || (run.status === 'failed' && mayRetry(run))) {
      await Promise.race([collect(date), sleep(maxWaitMs)]);
    }
  }
  return readNewsDay(date);
}

function mayRetry(run: store.NewsRunRow | null): boolean {
  if (!run) return true;
  if (run.status === 'running') return !generating.has(run.date) && Date.now() - (run.started_at ?? 0) > STALE_RUN_MS;
  const waited = Date.now() - (run.finished_at ?? run.started_at ?? 0) > RETRY_INTERVAL_MS;
  // a day cut short by the limit is finished-but-incomplete: the scheduler tops
  // it up on its own once the limit has had an hour to reset
  if (run.status === 'ready') return LIMIT_RE.test(run.error ?? '') && waited;
  if (run.status !== 'failed') return false;
  return waited;
}

/** Once a minute: past the hour with nothing for today → collect. Covers a machine asleep at the hour. */
export function startNewsScheduler(): void {
  const tick = () => {
    const p = newsPrefs();
    if (!p.enabled || localHour() < p.hour) return;
    const date = today();
    if (mayRetry(store.getNewsRun(date))) void collect(date);
  };
  setTimeout(tick, 45_000);
  setInterval(tick, 60_000);
}

/** When the next scheduled run is, as epoch ms, in the briefing's timezone. */
function nextRunAt(p: NewsPrefs): number | null {
  if (!p.enabled) return null;
  const tomorrow = () => {
    const d = new Date(today() + 'T12:00:00');
    d.setDate(d.getDate() + 1);
    return d.toISOString().slice(0, 10);
  };
  // past the hour with nothing for today: the next tick runs it, so there is no "next" to name
  const date = localHour() < p.hour ? today() : store.getNewsRun(today()) ? tomorrow() : null;
  if (!date) return null;
  // resolve `date` at `hour`:00 in the configured zone by probing UTC candidates
  // in quarter-hour steps — a whole-hour step would land on xx:30 in a
  // half-hour zone such as Australia/Adelaide
  const zone = tz();
  const fmt = new Intl.DateTimeFormat('en-CA', {
    timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false,
  });
  const base = Date.parse(date + 'T00:00:00Z') - 14 * 3_600_000;
  for (let q = 0; q < 48 * 4; q += 1) {
    const t = base + q * 900_000;
    const parts = fmt.formatToParts(new Date(t));
    const get = (k: string) => parts.find((x) => x.type === k)?.value ?? '';
    if (`${get('year')}-${get('month')}-${get('day')}` === date && Number(get('hour')) % 24 === p.hour && get('minute') === '00') return t;
  }
  return null;
}

// ---------------------------------------------------------------------------
// the archive
// ---------------------------------------------------------------------------
export interface ArchiveEntry {
  date: string;
  tech: number;
  world: number;
  generatedAt: number | null;
  status: store.NewsRunRow['status'] | 'file';
  error: string | null;
}

/** Every day on disk, newest first — from the folder, so a hand-made file counts too. */
export async function listArchive(): Promise<ArchiveEntry[]> {
  const dir = newsDir();
  let names: string[] = [];
  try {
    names = await fs.readdir(dir);
  } catch {
    return [];
  }
  const runs = new Map(store.listNewsRuns().map((r) => [r.date, r]));
  const dates = names.filter((n) => /^\d{4}-\d{2}-\d{2}\.md$/.test(n)).map((n) => n.slice(0, 10)).sort().reverse().slice(0, 400);
  const out: ArchiveEntry[] = [];
  for (const date of dates) {
    const run = runs.get(date);
    if (run && run.status !== 'running') {
      out.push({ date, tech: run.tech_count, world: run.world_count, generatedAt: run.finished_at, status: run.status, error: run.error });
      continue;
    }
    // no row (a file from before the table, or one dropped in by hand): count the headings
    try {
      const text = await fs.readFile(path.join(dir, `${date}.md`), 'utf8');
      const techPart = text.split(/^## World/m)[0];
      const count = (s: string) => (s.match(/^### /gm) ?? []).length;
      out.push({ date, tech: count(techPart.split(/^## Tech/m)[1] ?? ''), world: count(text.split(/^## World/m)[1] ?? ''), generatedAt: statSync(path.join(dir, `${date}.md`)).mtimeMs, status: run?.status ?? 'file', error: run?.error ?? null });
    } catch {}
  }
  // a run in flight for a day with no file yet still belongs in the list
  const running = store.getNewsRun(today());
  if (running?.status === 'running' && !out.some((e) => e.date === running.date)) {
    out.unshift({ date: running.date, tech: 0, world: 0, generatedAt: null, status: 'running', error: null });
  }
  return out;
}

// ---------------------------------------------------------------------------
// routes
// ---------------------------------------------------------------------------
export function registerNewsRoutes(app: FastifyInstance): void {
  app.get('/api/news/settings', async () => {
    const p = newsPrefs();
    return { ...p, effectiveTopics: effectiveTopics(p), dir: newsDir(), defaultInstructions: DEFAULT_INSTRUCTIONS, maxItems: MAX_ITEMS };
  });

  app.put('/api/news/settings', async (req) => {
    const b = (req.body ?? {}) as Record<string, unknown>;
    const cur = newsPrefs();
    const count = (v: unknown, fallback: number, lo: number) => (Number.isInteger(v) ? Math.min(MAX_ITEMS, Math.max(lo, v as number)) : fallback);
    const next: NewsPrefs = {
      enabled: typeof b.enabled === 'boolean' ? b.enabled : cur.enabled,
      hour: Number.isInteger(b.hour) ? Math.min(23, Math.max(0, b.hour as number)) : cur.hour,
      techCount: count(b.techCount, cur.techCount, 1),
      worldCount: count(b.worldCount, cur.worldCount, 0),
      useBriefingTopics: typeof b.useBriefingTopics === 'boolean' ? b.useBriefingTopics : cur.useBriefingTopics,
      topics: b.topics === undefined ? cur.topics : asTopics(b.topics, []).slice(0, 24),
      // an empty string means "back to the default", which is what the Reset button sends
      instructions: typeof b.instructions === 'string' ? (b.instructions.trim() ? b.instructions.slice(0, 4000) : DEFAULT_INSTRUCTIONS) : cur.instructions,
      model: typeof b.model === 'string' ? b.model.slice(0, 40) : cur.model,
      effort: typeof b.effort === 'string' ? b.effort.slice(0, 20) : cur.effort,
    };
    store.setPref('news', next);
    broadcast({ type: 'news.settings' });
    return { ...next, effectiveTopics: effectiveTopics(next), dir: newsDir(), defaultInstructions: DEFAULT_INSTRUCTIONS, maxItems: MAX_ITEMS };
  });

  /** The prompt as it would go out for the first lane of each half — so an edit can be checked before 4 AM. */
  app.get('/api/news/prompt', async () => {
    const p = newsPrefs();
    const topics = effectiveTopics(p);
    const date = today();
    const sample = (half: Half, count: number) => {
      const lanes = planLanes(topics, half, count);
      return lanes.length ? { lanes: lanes.length, prompt: lanePrompt(date, lanes[0], [], p) } : null;
    };
    return { tech: sample('tech', p.techCount), world: sample('world', p.worldCount) };
  });

  app.get('/api/news/status', async () => {
    const p = newsPrefs();
    const date = today();
    return { today: date, run: store.getNewsRun(date), running: generating.has(date), nextRunAt: nextRunAt(p), enabled: p.enabled, hour: p.hour, dir: newsDir() };
  });

  /** Run it now. Rate-limited: a run is a dozen model calls with web search. */
  app.post('/api/news/collect', async (req, reply) => {
    const b = (req.body ?? {}) as { date?: string; force?: boolean };
    const date = typeof b.date === 'string' && ISO_DATE.test(b.date) ? b.date : today();
    if (date > today()) return reply.code(400).send({ error: 'that day has not happened yet' });
    const existing = store.getNewsRun(date);
    if (generating.has(date)) return { run: existing, running: true };
    const force = b.force === true || existing?.status === 'failed';
    if (existing?.status === 'ready' && !force) return { run: existing, running: false };
    const last = lastForced.get(date) ?? 0;
    const wait = FORCE_INTERVAL_MS - (Date.now() - last);
    if (wait > 0 && existing?.status === 'ready') {
      return reply.code(429).send({ error: `Collected ${Math.ceil((Date.now() - last) / 60_000)} min ago — try again in ${Math.ceil(wait / 60_000)} min.` });
    }
    lastForced.set(date, Date.now());
    void collect(date, force);
    return { run: store.getNewsRun(date), running: true };
  });

  app.get('/api/news/archive', async () => ({ dir: newsDir(), entries: await listArchive() }));

  app.get('/api/news/day/:date', async (req, reply) => {
    const { date } = req.params as { date: string };
    if (!ISO_DATE.test(date)) return reply.code(400).send({ error: 'date must be YYYY-MM-DD' });
    const file = mdPath(date);
    const exists = existsSync(file);
    let markdown: string | null = null;
    if (exists) {
      try {
        markdown = await fs.readFile(file, 'utf8');
      } catch {}
    }
    const day = await readNewsDay(date);
    return {
      date,
      exists,
      path: file,
      markdown,
      day,
      run: store.getNewsRun(date),
      running: generating.has(date),
      read: store.readItems(date).filter((k) => k.startsWith('news:')),
      links: store.itemLinks(date),
      saved: store.savedKeys(date),
    };
  });

  // ---- the reading list ----
  app.get('/api/news/saved', async () => ({ items: store.listSavedNews() }));

  /** Keep an item. Idempotent per story and day, from the archive or the briefing alike. */
  app.post('/api/news/saved', async (req, reply) => {
    const b = (req.body ?? {}) as Partial<{ date: string; title: string; url: string; source: string; half: string; why: string; summary: string; icon: string }>;
    if (typeof b.title !== 'string' || !b.title.trim()) return reply.code(400).send({ error: 'title is required' });
    const date = typeof b.date === 'string' && ISO_DATE.test(b.date) ? b.date : today();
    const str = (v: unknown, max: number) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : null);
    const { row, existed } = store.saveNewsItem({
      date,
      item: slugOf(b.title),
      title: b.title.trim().slice(0, 200),
      url: typeof b.url === 'string' && /^https?:\/\//.test(b.url) ? b.url.slice(0, 500) : null,
      source: str(b.source, 80),
      half: b.half === 'world' ? 'world' : 'tech',
      why: str(b.why, 400),
      summary: str(b.summary, 600),
      icon: ICONS.includes(b.icon as IconName) ? (b.icon as IconName) : null,
    });
    if (!existed) broadcast({ type: 'news.saved', date });
    return { saved: row, existed, count: store.countSavedNews() };
  });

  app.delete('/api/news/saved/:id', async (req, reply) => {
    const id = Number((req.params as { id?: string }).id);
    if (!Number.isInteger(id) || id <= 0) return reply.code(400).send({ error: 'bad id' });
    const row = store.unsaveNewsItem(id);
    if (!row) return reply.code(404).send({ error: 'not saved' });
    broadcast({ type: 'news.saved', date: row.date });
    return { removed: row, count: store.countSavedNews() };
  });

  /** Read state for an archive item. Same table as the briefing's, so it counts toward the same badges. */
  app.post('/api/news/read', async (req, reply) => {
    const b = (req.body ?? {}) as { date?: string; item?: string; read?: boolean };
    if (typeof b.item !== 'string' || !b.item.startsWith('news:')) return reply.code(400).send({ error: 'item is required' });
    const date = typeof b.date === 'string' && ISO_DATE.test(b.date) ? b.date : today();
    store.markRead(date, b.item, b.read !== false);
    broadcast({ type: 'news.read', date });
    return { read: store.readItems(date).filter((k) => k.startsWith('news:')) };
  });
}

/** The key the UI and the read-table use for one archive item. */
export const newsKey = (title: string): string => itemKey('news', title);
