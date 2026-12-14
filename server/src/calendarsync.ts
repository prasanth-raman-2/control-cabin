/**
 * Subscribed calendars.
 *
 * Google publishes a secret ICS address per calendar; Apple can publish one for
 * a shared calendar. Point `CALENDAR_ICS_URLS` at them and this keeps a mirror
 * in `calendar_events` so the morning briefing and the Today view see the same
 * days you do — no OAuth, no Cloud project, no tokens to refresh.
 *
 * Refreshed on a timer, so events added on your phone appear here on their own.
 * The feed is read-only by nature: Google regenerates it on its own schedule
 * and is often hours behind, which is fine for a briefing and wrong if you
 * wanted this to be your primary calendar.
 */
import ical, { type CalendarResponse, type VEvent } from 'node-ical';
import { createHash } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { config } from './config.js';
import * as store from './db.js';
import { localDate } from './planner.js';
import { broadcast } from './ws.js';

const tz = () => config.briefing.timezone || undefined;

export interface FeedStatus {
  id: string;
  label: string;
  events: number;
  at: number | null;
  ms: number | null;
  error: string | null;
  /** host + last few characters — recognisable, unusable */
  hint: string;
}

const status = new Map<string, FeedStatus>();
let syncing = false;

/**
 * Feeds come from the settings screen first, config.ini second.
 *
 * The URL is a credential — it reads the whole calendar with no login — so it
 * is never returned by any route; callers see a hashed id and a masked hint.
 */
export interface CalendarPrefs {
  refreshMinutes: number;
  pastDays: number;
  futureDays: number;
}

/** Cadence and window, editable from the settings page; config.ini is the default. */
export function calendarPrefs(): CalendarPrefs {
  const saved = store.getPref<Partial<CalendarPrefs>>('calendar', {});
  const num = (v: unknown, fallback: number, lo: number, hi: number) =>
    Number.isFinite(Number(v)) ? Math.min(hi, Math.max(lo, Math.round(Number(v)))) : fallback;
  return {
    refreshMinutes: num(saved.refreshMinutes, config.calendar.refreshMinutes, 5, 1440),
    pastDays: num(saved.pastDays, config.calendar.pastDays, 1, 365),
    futureDays: num(saved.futureDays, config.calendar.futureDays, 7, 730),
  };
}

export function feedUrls(): string[] {
  // `null` means "never configured here, use the operator's list"; an empty
  // array means "the user removed them all". Treating both as empty resurrected
  // an env-configured feed the moment you deleted it.
  const saved = store.getPref<string[] | null>('calendarFeeds', null);
  const list = Array.isArray(saved) ? saved : config.calendar.icsUrls;
  return list.map(normaliseUrl).filter((u): u is string => !!u);
}

/**
 * Apple hands out `webcal://` links, which is the same document over https.
 * Rejecting them is why "connect my Apple calendar" needed a hand-edit nobody
 * would guess at.
 */
export function normaliseUrl(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const url = raw.trim().replace(/^webcal:\/\//i, 'https://');
  return /^https?:\/\/.+/i.test(url) ? url : null;
}

/** Enough of the URL to recognise it, never enough to use it. */
function maskUrl(url: string): string {
  try {
    const u = new URL(url);
    return `${u.host}/…${url.slice(-12)}`;
  } catch {
    return '…' + url.slice(-12);
  }
}

/** A stable, non-secret id for a feed — the URL itself is a credential. */
function feedId(url: string): string {
  return 'ics:' + createHash('sha256').update(url).digest('hex').slice(0, 12);
}

/** Local wall-clock `YYYY-MM-DDTHH:mm`, matching what the console stores for its own events. */
function toLocalIso(d: Date, allDay: boolean): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: tz(),
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(d);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? '00';
  const date = `${get('year')}-${get('month')}-${get('day')}`;
  // 'en-CA' renders midnight as 24; normalise it
  const hour = get('hour') === '24' ? '00' : get('hour');
  return allDay ? date : `${date}T${hour}:${get('minute')}`;
}

/**
 * Expand one parsed calendar into concrete occurrences inside the window.
 *
 * Recurring events are the whole difficulty here: node-ical gives an RRULE set
 * per event, and Google puts its exceptions in the same feed — EXDATE for
 * deletions and a `recurrences` map for occurrences that were edited.
 */
function expand(parsed: CalendarResponse, from: Date, to: Date) {
  const out: { title: string; start: string; end: string | null; allDay: boolean; notes: string | null; uid: string }[] = [];

  for (const entry of Object.values(parsed)) {
    const ev = entry as VEvent;
    if (!ev || ev.type !== 'VEVENT' || !ev.start) continue;
    if ((ev as unknown as { status?: string }).status === 'CANCELLED') continue;

    const title = String(ev.summary ?? '').trim() || '(untitled)';
    const notes = typeof ev.location === 'string' && ev.location.trim() ? ev.location.trim().slice(0, 300) : null;
    const uid = String(ev.uid ?? title);
    // node-ical marks all-day events with datetype 'date'
    const allDay = (ev.start as unknown as { dateOnly?: boolean }).dateOnly === true || (ev as unknown as { datetype?: string }).datetype === 'date';
    const durationMs = ev.end ? +ev.end - +ev.start : 0;

    const push = (start: Date, end: Date | null) => {
      if (start < from || start > to) return;
      out.push({ title, start: toLocalIso(start, allDay), end: end ? toLocalIso(end, allDay) : null, allDay, notes, uid });
    };

    if (!ev.rrule) {
      push(ev.start as Date, (ev.end as Date) ?? null);
      continue;
    }

    // occurrences that were edited individually replace the generated one
    const overrides = new Map<string, VEvent>();
    for (const [key, value] of Object.entries(ev.recurrences ?? {})) overrides.set(key.slice(0, 10), value as VEvent);
    const excluded = new Set<string>(
      (Array.isArray(ev.exdate) ? ev.exdate : Object.values(ev.exdate ?? {})).map((d: unknown) => new Date(d as Date).toISOString().slice(0, 10)),
    );

    for (const occurrence of ev.rrule.between(from, to, true)) {
      const key = occurrence.toISOString().slice(0, 10);
      if (excluded.has(key)) continue;
      const override = overrides.get(key);
      if (override?.start) {
        push(override.start as Date, (override.end as Date) ?? null);
      } else {
        push(occurrence, durationMs ? new Date(+occurrence + durationMs) : null);
      }
    }
  }
  return out;
}

/** Fetch every configured feed and replace its mirror. Never throws. */
export async function syncCalendars(): Promise<FeedStatus[]> {
  if (syncing) return [...status.values()];
  syncing = true;
  const window = calendarPrefs();
  const from = localDate(-window.pastDays, tz());
  const to = localDate(window.futureDays, tz());
  const fromDate = new Date(from + 'T00:00:00');
  const toDate = new Date(to + 'T23:59:59');

  try {
    for (const url of feedUrls()) {
      const id = feedId(url);
      const started = Date.now();
      const previous = status.get(id);
      try {
        const parsed = await ical.async.fromURL(url);
        const label = String((parsed as Record<string, unknown>)['X-WR-CALNAME'] ?? '') || 'Calendar';
        const rows = expand(parsed, fromDate, toDate);
        store.replaceFeedEvents(id, from, to, rows);
        status.set(id, { id, label, events: rows.length, at: Date.now(), ms: Date.now() - started, error: null, hint: maskUrl(url) });
      } catch (e: any) {
        // Keep the last good mirror: a flaky fetch must not empty the calendar.
        status.set(id, {
          id,
          label: previous?.label ?? 'Calendar',
          events: previous?.events ?? 0,
          at: previous?.at ?? null,
          ms: Date.now() - started,
          error: String(e?.message ?? e).slice(0, 200),
          hint: maskUrl(url),
        });
        console.error(`[calendar ${id}] sync failed:`, e?.message ?? e);
      }
    }
  } finally {
    syncing = false;
  }
  broadcast({ type: 'planner.changed', kind: 'events' });
  return [...status.values()];
}

let timer: ReturnType<typeof setInterval> | undefined;
let timerMinutes = 0;

/**
 * Start the refresh loop, idempotently.
 *
 * The loop used to be skipped entirely when there were no feeds at boot — so
 * subscribing your *first* calendar from the settings screen synced once and
 * then never again until a restart, while the UI said it was syncing
 * automatically. Adding a feed now starts the timer.
 */
export function startCalendarSync(): void {
  const minutes = calendarPrefs().refreshMinutes;
  if (timer && timerMinutes === minutes) return;
  if (timer) clearInterval(timer);   // the cadence changed in settings
  else setTimeout(() => void syncCalendars(), 10_000);   // a little after boot
  timerMinutes = minutes;
  timer = setInterval(() => void syncCalendars(), minutes * 60_000);
}

export function registerCalendarRoutes(app: FastifyInstance): void {
  /** What is subscribed and how it is doing. Never returns the URLs themselves. */
  app.get('/api/calendar/feeds', async () => {
    const urls = feedUrls();
    // a feed that has never synced still deserves a row, or the UI cannot show it
    const rows = urls.map((u) => status.get(feedId(u)) ?? { id: feedId(u), label: 'Not synced yet', events: 0, at: null, ms: null, error: null, hint: maskUrl(u) });
    return { configured: urls.length, ...calendarPrefs(), feeds: rows };
  });

  /** Cadence and how far the mirror reaches. */
  app.put('/api/calendar/settings', async (req) => {
    const b = (req.body ?? {}) as Partial<CalendarPrefs>;
    const current = calendarPrefs();
    store.setPref('calendar', { ...current, ...b });
    startCalendarSync();   // pick up a new cadence without a restart
    broadcast({ type: 'planner.changed', kind: 'events' });
    return calendarPrefs();
  });

  app.post('/api/calendar/refresh', async () => ({ feeds: await syncCalendars() }));

  /** Subscribe to another calendar. The URL is validated by fetching it once. */
  app.post('/api/calendar/feeds', async (req, reply) => {
    const url = normaliseUrl((req.body as { url?: string })?.url);
    if (!url) return reply.code(400).send({ error: 'that is not a calendar URL' });
    const urls = feedUrls();
    if (urls.includes(url)) return reply.code(409).send({ error: 'already subscribed to that calendar' });
    try {
      const parsed = await ical.async.fromURL(url);
      const events = Object.values(parsed).filter((e) => (e as VEvent).type === 'VEVENT').length;
      if (!events) return reply.code(400).send({ error: 'that URL fetched, but contained no events' });
    } catch (e: any) {
      return reply.code(400).send({ error: `could not read that calendar — ${String(e?.message ?? e).slice(0, 140)}` });
    }
    store.setPref('calendarFeeds', [...urls, url]);
    startCalendarSync();   // the first feed added here must start the loop
    await syncCalendars();
    return { feeds: [...status.values()] };
  });

  /** Unsubscribe, and drop that feed's mirrored events. */
  app.delete('/api/calendar/feeds/:id', async (req, reply) => {
    const id = String((req.params as { id?: string })?.id ?? '');
    const urls = feedUrls();
    const keep = urls.filter((u) => feedId(u) !== id);
    if (keep.length === urls.length) return reply.code(404).send({ error: 'no such subscription' });
    store.setPref('calendarFeeds', keep);
    store.replaceFeedEvents(id, localDate(-3650, tz()), localDate(3650, tz()), []);
    status.delete(id);
    broadcast({ type: 'planner.changed', kind: 'events' });
    return { feeds: [...status.values()] };
  });
}
