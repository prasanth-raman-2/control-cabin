import { useEffect, useMemo, useState } from 'react';
import {
  ArrowClockwise, ArrowSquareOut, CaretLeft, CaretRight, ChatCircleDots, CheckCircle, Circle, FileText, GearSix, MagnifyingGlass,
  Newspaper, Star, WarningCircle,
} from '@phosphor-icons/react';
import { useStore } from '../store';
import EmptyState from './EmptyState';
import { Chip, Panel, itemKey, itemSlug } from './TodayView';
import { Markdown } from './Message';
import { briefIcon } from '@/lib/briefIcons';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/skeleton';
import { cn } from '@/lib/utils';
import type { Half, NewsArchiveEntry, NewsItem, NewsLaneLog, SavedNewsItem } from '../types';

/**
 * The News area: Days (the archive, one day at a time) and Saved (the reading
 * list), behind one segmented control.
 *
 * Every row carries its actions in plain words at rest — "Mark as read",
 * "Save", "Discuss" — because an icon that is secretly a toggle is not a
 * control anyone finds. A day is paged twenty at a time; within a page the
 * read rows sink to the bottom so the eye lands on new material without
 * anything vanishing. Saved is a queue: newest first, same rows, same pager.
 */

const ISO = /^\d{4}-\d{2}-\d{2}$/;
const PAGE = 20;
const HIDE_READ_KEY = 'cc.news.hideRead';

function dayLabel(iso: string, style: 'long' | 'short' | 'day' = 'long'): string {
  const [y, m, d] = iso.split('-').map(Number);
  const date = new Date(y, m - 1, d);
  if (style === 'long') return date.toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
  if (style === 'day') return date.toLocaleDateString(undefined, { day: 'numeric', month: 'long' });
  return date.toLocaleDateString(undefined, { weekday: 'short', day: 'numeric' });
}
function monthLabel(iso: string): string {
  const [y, m] = iso.split('-').map(Number);
  return new Date(y, m - 1, 1).toLocaleDateString(undefined, { month: 'long', year: 'numeric' });
}
function clock(ts: number): string {
  return new Date(ts).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
}
function savedLabel(ts: number): string {
  return new Date(ts).toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' });
}

/** One row's worth of data, whichever list it came from. */
interface Row {
  /** the read key (`news:` + slug) */
  key: string;
  slug: string;
  date: string;
  title: string;
  url?: string | null;
  source?: string | null;
  half: Half;
  why?: string | null;
  summary?: string | null;
  icon?: string;
  /** the lane that found it; saved rows do not carry one */
  topic?: string;
  tags?: string[];
  read: boolean;
  savedId?: number;
  savedAt?: number;
  link?: string;
}

export default function NewsView() {
  const mode = useStore((s) => s.newsMode);
  const date = useStore((s) => s.newsDate);
  const day = useStore((s) => s.newsDay);
  const archive = useStore((s) => s.newsArchive);
  const status = useStore((s) => s.newsStatus);
  const loading = useStore((s) => s.newsLoading);
  const saved = useStore((s) => s.newsSaved);
  const savedLoaded = useStore((s) => s.newsSavedLoaded);
  const openNews = useStore((s) => s.openNews);
  const openSaved = useStore((s) => s.openSavedNews);
  const collect = useStore((s) => s.collectNews);
  const setView = useStore((s) => s.setView);
  const markRead = useStore((s) => s.markNewsRead);
  const toast = useStore((s) => s.toast);

  const [half, setHalf] = useState<'all' | Half>('all');
  const [query, setQuery] = useState('');
  const [topic, setTopic] = useState<string | null>(null);
  const [hideRead, setHideRead] = useState(() => {
    try {
      return localStorage.getItem(HIDE_READ_KEY) === '1';
    } catch {
      return false;
    }
  });
  const [showMd, setShowMd] = useState(false);
  const [page, setPage] = useState(1);
  const [focus, setFocus] = useState(-1);
  useEffect(() => {
    setTopic(null);
    setQuery('');
    setShowMd(false);
    setPage(1);
    setFocus(-1);
  }, [date, mode]);
  useEffect(() => {
    setPage(1);
    setFocus(-1);
  }, [half, topic, query, hideRead]);
  useEffect(() => {
    try {
      localStorage.setItem(HIDE_READ_KEY, hideRead ? '1' : '0');
    } catch {}
  }, [hideRead]);

  const today = status?.today ?? date;
  const isToday = date === today;
  const running = day?.running || (status?.running && status.today === date) || false;
  const newer = useMemo(() => archive.filter((e) => e.date > date).at(-1)?.date ?? null, [archive, date]);
  const older = useMemo(() => archive.find((e) => e.date < date)?.date ?? null, [archive, date]);

  // ---- the rows, whichever mode ----
  const dayRows = useMemo<Row[]>(() => {
    const items = [...(day?.day?.tech ?? []), ...(day?.day?.world ?? [])];
    return items.map((it: NewsItem) => {
      const slug = itemSlug(it.title);
      const key = itemKey('news', it.title);
      return {
        key, slug, date: day!.date, title: it.title, url: it.url, source: it.source, half: it.half, why: it.why, summary: it.summary,
        icon: it.icon, topic: it.topic, tags: it.tags, read: day!.read.includes(key), savedId: day!.saved?.[slug], link: day!.links[key],
      };
    });
  }, [day]);
  const savedRows = useMemo<Row[]>(
    () =>
      saved.map((x: SavedNewsItem) => ({
        key: `news:${x.item}`, slug: x.item, date: x.date, title: x.title, url: x.url, source: x.source, half: x.half, why: x.why,
        summary: x.summary, icon: x.icon ?? undefined, read: !!x.read, savedId: x.id, savedAt: x.saved_at,
      })),
    [saved],
  );
  const rows = mode === 'saved' ? savedRows : dayRows;
  const topics = useMemo(() => {
    const pool = half === 'all' ? dayRows : dayRows.filter((r) => r.half === half);
    return [...new Set(pool.map((r) => r.topic).filter((t): t is string => !!t))];
  }, [dayRows, half]);
  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return rows.filter(
      (r) =>
        (mode === 'saved' || half === 'all' || r.half === half) &&
        (mode === 'saved' || !topic || r.topic === topic) &&
        (!hideRead || !r.read) &&
        (!q || `${r.title} ${r.summary ?? ''} ${r.why ?? ''} ${r.source ?? ''} ${(r.tags ?? []).join(' ')}`.toLowerCase().includes(q)),
    );
  }, [rows, mode, half, topic, hideRead, query, day]);
  const pageCount = Math.max(1, Math.ceil(filtered.length / PAGE));
  const current = Math.min(page, pageCount);
  const pageRows = useMemo(() => {
    const slice = filtered.slice((current - 1) * PAGE, current * PAGE);
    // read rows sink within the page; order is otherwise stable so page numbers mean something
    return [...slice].sort((a, b) => Number(a.read) - Number(b.read));
  }, [filtered, current]);
  const unreadOnPage = pageRows.filter((r) => !r.read);
  const first = filtered.length ? (current - 1) * PAGE + 1 : 0;
  const last = Math.min(current * PAGE, filtered.length);

  // ---- keyboard: [ ] pages, j k rows, r read, s save ----
  const saveItem = useStore((s) => s.saveNewsItem);
  const unsaveItem = useStore((s) => s.unsaveNewsItem);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable)) return;
      if (e.key === '[') setPage((p) => Math.max(1, p - 1));
      else if (e.key === ']') setPage((p) => Math.min(pageCount, p + 1));
      else if (e.key === 'j') setFocus((f) => Math.min(pageRows.length - 1, f + 1));
      else if (e.key === 'k') setFocus((f) => Math.max(0, f - 1));
      else if (e.key === 'r' && focus >= 0 && pageRows[focus]) void markRead(pageRows[focus].key, !pageRows[focus].read, pageRows[focus].date);
      else if (e.key === 's' && focus >= 0 && pageRows[focus]) {
        const r = pageRows[focus];
        if (r.savedId) void unsaveItem(r.savedId);
        else void saveItem({ date: r.date, title: r.title, url: r.url, source: r.source, half: r.half, why: r.why, summary: r.summary, icon: r.icon });
      } else return;
      e.preventDefault();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [pageCount, pageRows, focus, markRead, saveItem, unsaveItem]);
  useEffect(() => {
    document.querySelector('[data-news-focus="1"]')?.scrollIntoView({ block: 'nearest' });
  }, [focus]);

  const lanes = useMemo<NewsLaneLog[]>(() => {
    try {
      return day?.run?.log ? (JSON.parse(day.run.log) as NewsLaneLog[]) : [];
    } catch {
      return [];
    }
  }, [day?.run?.log]);
  const failedLanes = lanes.filter((l) => l.error).length;
  /** the run finished but did not finish the job — the session limit stopped it */
  const cutShort = /limit/i.test(day?.run?.error ?? '') && day?.run?.status === 'ready';
  const readCount = dayRows.filter((r) => r.read).length;
  const savedUnread = saved.filter((x) => !x.read).length;

  async function markPage() {
    for (const r of unreadOnPage) await markRead(r.key, true, r.date);
    toast(`${unreadOnPage.length} marked as read`);
  }

  const pager = (compact: boolean) =>
    filtered.length > 0 && (
      <div className={cn('flex items-center gap-1 text-[11px] text-muted-foreground', compact && 'hidden sm:flex')}>
        <span className="mono tabular-nums">
          {compact ? `${first}–${last} of ${filtered.length}` : `Page ${current} of ${pageCount}`}
        </span>
        <Button variant="ghost" size="icon-sm" className="size-6" disabled={current <= 1} onClick={() => setPage(current - 1)} aria-label="Previous page">
          <CaretLeft size={12} />
        </Button>
        <Button variant="ghost" size="icon-sm" className="size-6" disabled={current >= pageCount} onClick={() => setPage(current + 1)} aria-label="Next page">
          <CaretRight size={12} />
        </Button>
      </div>
    );

  const segmented = (
    <div role="tablist" aria-label="News" className="inline-flex rounded-full border border-border p-0.5">
      {(
        [
          ['days', 'Days', 0],
          ['saved', 'Saved', savedUnread],
        ] as const
      ).map(([id, label, badge]) => (
        <button
          key={id}
          role="tab"
          aria-selected={mode === id}
          onClick={() => (id === 'days' ? openNews(date) : openSaved())}
          className={cn(
            'inline-flex h-7 items-center gap-1.5 rounded-full px-3 text-xs transition-colors touch:h-9',
            mode === id ? 'bg-accent text-accent-foreground' : 'text-muted-foreground hover:text-foreground',
          )}
        >
          {label}
          {badge > 0 && <span className="brief-dot rounded-full px-1.5 text-[10px] font-semibold text-background tabular-nums">{badge}</span>}
        </button>
      ))}
    </div>
  );

  return (
    <div className="h-full overflow-y-auto">
      <header className="border-b border-border bg-card/50">
        <div className="mx-auto max-w-6xl px-4 pt-5 pb-4 sm:px-6">
          <div className="flex flex-wrap items-end justify-between gap-3">
            <div className="min-w-0">
              <div className="text-[11px] tracking-wide text-muted-foreground uppercase">
                News · {mode === 'saved' ? 'Saved' : `Days${isToday ? ' · today' : ''}`}
              </div>
              <div className="mt-1.5">{segmented}</div>
              <h1 className="serif mt-2 text-2xl font-semibold text-balance sm:text-3xl">{mode === 'saved' ? 'Saved for later' : dayLabel(date)}</h1>
              <p className="mt-1 text-sm text-muted-foreground">
                {mode === 'saved'
                  ? savedLoaded
                    ? `${saved.length} saved · ${savedUnread} unread`
                    : 'Loading…'
                  : loading && !day
                    ? 'Loading…'
                    : day?.day
                      ? `${day.day.tech.length} tech · ${day.day.world.length} world · collected ${clock(day.day.generatedAt)} · ${readCount} read`
                      : running
                        ? 'Being collected now'
                        : day && !day.exists
                          ? 'Nothing collected for this day'
                          : ''}
                {mode === 'days' && failedLanes > 0 && (
                  <span className="ml-2 inline-flex items-center gap-1 text-highlight">
                    <WarningCircle size={12} /> {failedLanes} of {lanes.length} lanes failed
                  </span>
                )}
              </p>
            </div>
            {/* the day controls; one scrolling strip on a phone */}
            <div className="flex max-w-full items-center gap-1.5 overflow-x-auto pb-0.5">
              {mode === 'days' && (
                <>
                  <Button variant="ghost" size="icon-sm" disabled={!older} onClick={() => older && openNews(older)} aria-label="Previous day with news" title={older ?? undefined}>
                    <CaretLeft size={16} />
                  </Button>
                  <Input
                    type="date"
                    value={date}
                    max={today}
                    onChange={(e) => ISO.test(e.target.value) && openNews(e.target.value)}
                    className="h-8 w-[150px] shrink-0 text-xs"
                    aria-label="Pick a day"
                  />
                  <Button variant="ghost" size="icon-sm" disabled={!newer} onClick={() => newer && openNews(newer)} aria-label="Next day with news" title={newer ?? undefined}>
                    <CaretRight size={16} />
                  </Button>
                  {!isToday && (
                    <Button variant="secondary" size="sm" className="shrink-0" onClick={() => openNews(today)}>
                      Today
                    </Button>
                  )}
                  {isToday && (
                    <Button
                      variant="secondary" size="sm" className="shrink-0"
                      onClick={() => void collect({ force: !!day?.exists })}
                      disabled={running}
                      title={cutShort ? 'Picks up where the last run stopped' : 'Runs the collector now — one web search per topic'}
                    >
                      <ArrowClockwise size={14} className={running ? 'animate-spin' : undefined} />{' '}
                      {running ? 'Collecting…' : cutShort ? 'Top up' : day?.exists ? 'Collect again' : 'Collect now'}
                    </Button>
                  )}
                  {day?.markdown && (
                    <Button variant="ghost" size="sm" className="shrink-0" onClick={() => setShowMd((v) => !v)} aria-pressed={showMd} title={day.path}>
                      <FileText size={14} /> {showMd ? 'Cards' : 'Markdown'}
                    </Button>
                  )}
                </>
              )}
              <Button variant="ghost" size="icon-sm" className="shrink-0" onClick={() => setView('briefing')} aria-label="News collector settings" title="Settings">
                <GearSix size={16} />
              </Button>
            </div>
          </div>
        </div>
      </header>

      <div className={cn('mx-auto max-w-6xl gap-6 px-4 py-6 safe-b sm:px-6', mode === 'days' ? 'grid lg:grid-cols-[220px_minmax(0,1fr)]' : 'grid')}>
        {mode === 'days' && (
          <aside className="hidden lg:block">
            <ArchiveList entries={archive} current={date} onPick={openNews} />
          </aside>
        )}

        <div className="min-w-0 space-y-4">
          {mode === 'days' && running && (
            <div className="rounded-xl border border-border bg-secondary/40 p-4 text-sm text-muted-foreground">
              Collecting {isToday ? "today's" : 'the'} news — one search per topic, two at a time. Ten minutes or so.
              {day?.run?.started_at ? ` Started ${clock(day.run.started_at)}.` : ''}
              {day?.exists ? ' What is below stays until the new run lands.' : ''}
            </div>
          )}
          {mode === 'days' && day?.run?.status === 'failed' && !running && (
            <div className="flex items-start gap-2 rounded-xl border border-border bg-secondary/40 p-4 text-sm">
              <WarningCircle size={16} className="mt-0.5 shrink-0 text-highlight" />
              <span className="text-muted-foreground">The last run failed — {day.run.error}. Collect now tries again.</span>
            </div>
          )}
          {mode === 'days' && day?.run?.status === 'ready' && day.run.error && !running && (
            <div className="flex items-start gap-2 rounded-xl border border-border bg-secondary/40 p-4 text-sm">
              <WarningCircle size={16} className="mt-0.5 shrink-0 text-highlight" />
              <span className="text-muted-foreground">{day.run.error}</span>
            </div>
          )}

          {mode === 'saved' ? (
            !savedLoaded ? (
              <div className="space-y-3 pt-2">
                <Skeleton className="h-4 w-2/3" />
                <Skeleton className="h-4 w-1/2" />
              </div>
            ) : saved.length === 0 ? (
              <EmptyState
                icon={<Star size={32} />}
                title="Nothing saved yet"
                action={
                  <Button size="sm" variant="secondary" onClick={() => openNews(today)}>
                    Today's news
                  </Button>
                }
              >
                Save any item in a day's news or in the briefing and it waits here.
              </EmptyState>
            ) : (
              <>
                <label className="relative block max-w-sm">
                  <MagnifyingGlass size={14} className="pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2 text-muted-foreground" />
                  <Input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search saved" className="h-8 pl-8 text-xs" aria-label="Search saved items" />
                </label>
                <Panel title="Saved" action={pager(true)}>
                  {filtered.length === 0 ? (
                    <EmptyState compact title="Nothing saved matches">Try another word.</EmptyState>
                  ) : (
                    <ul className="divide-y divide-border">
                      {pageRows.map((r, i) => (
                        <NewsRow key={`${r.date}:${r.slug}`} row={r} focused={i === focus} showDay />
                      ))}
                    </ul>
                  )}
                  <PagerBar current={current} pageCount={pageCount} setPage={setPage} unread={unreadOnPage.length} onMarkPage={markPage} />
                </Panel>
              </>
            )
          ) : loading && !day ? (
            <div className="space-y-3 pt-2">
              <Skeleton className="h-4 w-2/3" />
              <Skeleton className="h-4 w-1/2" />
              <Skeleton className="h-4 w-3/5" />
            </div>
          ) : !day || !day.exists ? (
            !running && (
              <EmptyState
                icon={<Newspaper size={32} />}
                title={isToday ? 'Nothing collected yet today' : 'No news for this day'}
                action={
                  isToday ? (
                    status?.enabled ? (
                      <Button size="sm" onClick={() => void collect()}>
                        <ArrowClockwise size={14} /> Collect now
                      </Button>
                    ) : (
                      <Button size="sm" variant="secondary" onClick={() => setView('briefing')}>
                        Settings
                      </Button>
                    )
                  ) : older ? (
                    <Button size="sm" variant="secondary" onClick={() => openNews(older)}>
                      Go to {dayLabel(older, 'short')}
                    </Button>
                  ) : undefined
                }
              >
                {isToday
                  ? status?.enabled
                    ? `The collector runs at ${String(status.hour).padStart(2, '0')}:00${status.nextRunAt ? `, next at ${clock(status.nextRunAt)}` : ''}.`
                    : 'The collector is turned off in settings.'
                  : 'The collector did not run, or the file was removed.'}
              </EmptyState>
            )
          ) : showMd || !day.day ? (
            day.markdown ? (
              <Panel title={day.path.split('/').pop()} action={<span className="mono text-[11px] text-muted-foreground">{day.path}</span>}>
                <div className="px-5 py-4">
                  <Markdown text={day.markdown} />
                </div>
              </Panel>
            ) : (
              <EmptyState icon={<FileText size={32} />} title="The file could not be read">
                {day.path}
              </EmptyState>
            )
          ) : (
            <>
              <div className="flex flex-wrap items-center gap-2">
                <Chip on={half === 'all'} onClick={() => setHalf('all')}>All {dayRows.length}</Chip>
                <Chip on={half === 'tech'} onClick={() => setHalf('tech')}>Tech {day.day.tech.length}</Chip>
                <Chip on={half === 'world'} onClick={() => setHalf('world')}>World {day.day.world.length}</Chip>
                <Chip on={hideRead} onClick={() => setHideRead((v) => !v)}>Hide read</Chip>
                <label className="relative min-w-[180px] flex-1 sm:ml-auto sm:flex-none">
                  <MagnifyingGlass size={14} className="pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2 text-muted-foreground" />
                  <Input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search this day" className="h-8 pl-8 text-xs" aria-label="Search this day's news" />
                </label>
              </div>
              {topics.length > 1 && (
                <div className="-mx-1 flex gap-1.5 overflow-x-auto px-1 pb-1 sm:flex-wrap">
                  {topics.map((t) => (
                    <button
                      key={t}
                      onClick={() => setTopic(topic === t ? null : t)}
                      aria-pressed={topic === t}
                      className={cn(
                        'shrink-0 rounded-full border px-2.5 py-1 text-[11px] transition-colors',
                        topic === t ? 'border-accent-foreground/60 bg-accent text-accent-foreground' : 'border-border text-muted-foreground hover:text-foreground',
                      )}
                    >
                      {t}
                    </button>
                  ))}
                </div>
              )}
              <Panel title={half === 'all' ? 'Everything' : half === 'tech' ? 'In tech' : 'In the world'} action={pager(true)}>
                {filtered.length === 0 ? (
                  hideRead && dayRows.length > 0 && !query && !topic ? (
                    <EmptyState compact title="All read on this day">Turn off Hide read to see them again.</EmptyState>
                  ) : (
                    <EmptyState compact title="Nothing matches">Try another word, or clear the topic.</EmptyState>
                  )
                ) : (
                  <ul className="divide-y divide-border">
                    {pageRows.map((r, i) => {
                      const label = half === 'all' && (i === 0 || pageRows[i - 1].half !== r.half);
                      return (
                        <NewsRow key={r.slug} row={r} focused={i === focus} section={label ? (r.half === 'tech' ? 'In tech' : 'In the world') : undefined} />
                      );
                    })}
                  </ul>
                )}
                <PagerBar current={current} pageCount={pageCount} setPage={setPage} unread={unreadOnPage.length} onMarkPage={markPage} />
              </Panel>
              {lanes.length > 0 && (
                <details className="rounded-xl border border-border bg-card px-4 py-3 text-sm">
                  <summary className="cursor-pointer text-muted-foreground">
                    How it was collected — {lanes.length} lane{lanes.length === 1 ? '' : 's'}
                    {failedLanes ? `, ${failedLanes} failed` : ''}
                  </summary>
                  <ul className="mt-2 space-y-1 text-xs">
                    {lanes.map((l, i) => (
                      <li key={i} className="flex flex-wrap items-baseline gap-x-2">
                        <span className="mono w-10 shrink-0 text-muted-foreground uppercase">{l.half}</span>
                        <span className="min-w-0 flex-1">{l.topics.join(', ')}</span>
                        <span className="mono text-muted-foreground tabular-nums">
                          {l.kept}/{l.want} kept · {Math.round(l.ms / 1000)}s
                        </span>
                        {l.error && <span className="basis-full text-highlight">{l.error}</span>}
                      </li>
                    ))}
                  </ul>
                </details>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}

function PagerBar({
  current, pageCount, setPage, unread, onMarkPage,
}: {
  current: number;
  pageCount: number;
  setPage: (n: number) => void;
  unread: number;
  onMarkPage: () => Promise<void>;
}) {
  if (pageCount <= 1 && unread === 0) return null;
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-2 border-t border-border px-4 py-2.5 text-xs text-muted-foreground sm:px-5">
      {pageCount > 1 && (
        <div className="flex items-center gap-1">
          <Button variant="ghost" size="sm" className="h-7 px-2 text-xs" disabled={current <= 1} onClick={() => setPage(current - 1)}>
            <CaretLeft size={12} /> Prev
          </Button>
          <span className="mono tabular-nums">
            <span className="hidden sm:inline">Page </span>{current}<span className="hidden sm:inline"> of </span><span className="sm:hidden"> / </span>{pageCount}
          </span>
          <Button variant="ghost" size="sm" className="h-7 px-2 text-xs" disabled={current >= pageCount} onClick={() => setPage(current + 1)}>
            Next <CaretRight size={12} />
          </Button>
        </div>
      )}
      {unread > 0 && (
        <Button variant="ghost" size="sm" className="ml-auto h-7 px-2 text-xs" onClick={() => void onMarkPage()}>
          Mark these {unread} as read
        </Button>
      )}
    </div>
  );
}

/** Days with files, newest first, grouped by month. */
function ArchiveList({ entries, current, onPick }: { entries: NewsArchiveEntry[]; current: string; onPick: (d: string) => void }) {
  const months = useMemo(() => {
    const m = new Map<string, NewsArchiveEntry[]>();
    for (const e of entries) {
      const key = e.date.slice(0, 7);
      m.set(key, [...(m.get(key) ?? []), e]);
    }
    return [...m.entries()];
  }, [entries]);
  if (!entries.length) return <p className="text-xs text-muted-foreground">No days collected yet.</p>;
  return (
    <nav aria-label="Archive" className="space-y-4">
      {months.map(([month, days]) => (
        <div key={month}>
          <div className="mb-1 px-2 text-[11px] tracking-wide text-muted-foreground uppercase">{monthLabel(month + '-01')}</div>
          <ul className="space-y-0.5">
            {days.map((e) => {
              const on = e.date === current;
              return (
                <li key={e.date}>
                  <button
                    onClick={() => onPick(e.date)}
                    aria-current={on ? 'date' : undefined}
                    className={cn(
                      'flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm transition-colors',
                      on ? 'bg-accent text-accent-foreground' : 'text-muted-foreground hover:bg-secondary/60 hover:text-foreground',
                    )}
                  >
                    <span className="min-w-0 flex-1 truncate">{dayLabel(e.date, 'short')}</span>
                    {e.status === 'running' ? (
                      <ArrowClockwise size={12} className="animate-spin" />
                    ) : e.status === 'failed' ? (
                      <WarningCircle size={12} className="text-highlight" />
                    ) : (
                      <span className="mono text-[11px] tabular-nums opacity-80">{e.tech + e.world}</span>
                    )}
                  </button>
                </li>
              );
            })}
          </ul>
        </div>
      ))}
    </nav>
  );
}

/** One story. The actions are words, always visible; the icon is decoration. */
function NewsRow({ row: r, focused, section, showDay }: { row: Row; focused: boolean; section?: string; showDay?: boolean }) {
  const markRead = useStore((s) => s.markNewsRead);
  const saveItem = useStore((s) => s.saveNewsItem);
  const unsaveItem = useStore((s) => s.unsaveNewsItem);
  const discuss = useStore((s) => s.discussNewsItem);
  const setActiveChat = useStore((s) => s.setActiveChat);
  const setView = useStore((s) => s.setView);
  const openNews = useStore((s) => s.openNews);
  const Icon = briefIcon(r.icon, r.half === 'tech' ? Circle : Newspaper);
  const meta = [r.half === 'tech' ? 'Tech' : 'World', r.source].filter(Boolean).join(' · ');
  const tags = (r.tags ?? []).slice(0, 3).join(' · ');
  return (
    <>
      {section && <li className="px-4 pt-3 pb-1 text-[11px] tracking-wide text-muted-foreground uppercase sm:px-5">{section}</li>}
      <li
        data-news-focus={focused ? '1' : undefined}
        className={cn('flex gap-3.5 px-4 py-4 transition-opacity sm:px-5', r.read && 'opacity-60', focused && 'ring-2 ring-ring ring-inset')}
      >
        <span className="brief-accent mt-0.5 hidden size-8 shrink-0 place-items-center sm:grid" aria-hidden>
          <Icon size={20} weight="duotone" />
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5">
            {r.url ? (
              <a href={r.url} target="_blank" rel="noreferrer" className={cn('inline-flex min-w-0 items-start gap-1 text-[15px] hover:underline', r.read ? 'font-normal' : 'font-medium')}>
                {r.title}
                <ArrowSquareOut size={12} className="mt-1 shrink-0 text-muted-foreground" />
              </a>
            ) : (
              <span className={cn('text-[15px]', r.read ? 'font-normal' : 'font-medium')}>{r.title}</span>
            )}
            <span className="text-[11px] text-muted-foreground sm:ml-auto">
              {meta}
              {tags && <span className="hidden sm:inline"> · {tags}</span>}
            </span>
          </div>
          {r.why && <p className="mt-1 text-[15px] leading-relaxed text-foreground/90">{r.why}</p>}
          {r.summary && <p className="mt-0.5 line-clamp-2 text-[13px] leading-relaxed text-muted-foreground">{r.summary}</p>}
          {showDay && r.savedAt && (
            <p className="mt-0.5 text-[11px] text-muted-foreground">
              Saved {savedLabel(r.savedAt)} ·{' '}
              <button onClick={() => openNews(r.date)} className="hover:text-foreground hover:underline">
                from {dayLabel(r.date, 'day')} news
              </button>
            </p>
          )}
          <div className="mt-1.5 -ml-2 flex flex-wrap items-center gap-0.5">
            <Button
              variant="ghost" size="sm"
              className={cn('h-7 px-2 text-xs touch:h-10', r.read ? 'brief-accent' : 'text-muted-foreground')}
              aria-pressed={r.read}
              title={r.read ? 'Mark as unread' : undefined}
              onClick={() => void markRead(r.key, !r.read, r.date)}
            >
              {r.read ? <><CheckCircle size={13} weight="fill" /> Read</> : <><Circle size={13} /> Mark as read</>}
            </Button>
            <Button
              variant="ghost" size="sm"
              className={cn('h-7 px-2 text-xs touch:h-10', r.savedId ? 'brief-accent' : 'text-muted-foreground')}
              aria-pressed={!!r.savedId}
              title={r.savedId ? 'Remove from Saved' : undefined}
              onClick={() =>
                r.savedId
                  ? void unsaveItem(r.savedId)
                  : void saveItem({ date: r.date, title: r.title, url: r.url, source: r.source, half: r.half, why: r.why, summary: r.summary, icon: r.icon })
              }
            >
              <Star size={13} weight={r.savedId ? 'fill' : 'regular'} /> {r.savedId ? 'Saved' : 'Save'}
            </Button>
            <Button
              variant="ghost" size="sm" className="h-7 px-2 text-xs text-muted-foreground touch:h-10"
              onClick={() => {
                if (r.link) {
                  setActiveChat(r.link);
                  setView('chat');
                } else {
                  discuss(r.key, `From the news on ${r.date}:\n\n**${r.title}**\n${r.why ?? ''}${r.url ? `\n${r.url}` : ''}\n\nHelp me think through what this means for what I am working on.`, r.date);
                }
              }}
            >
              <ChatCircleDots size={13} /> {r.link ? 'Open chat' : 'Discuss'}
            </Button>
          </div>
        </div>
      </li>
    </>
  );
}
