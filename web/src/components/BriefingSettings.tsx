import { useEffect, useState, type FormEvent } from 'react';
import { ArrowClockwise, ArrowsClockwise, ArrowsLeftRight, CalendarPlus, CheckCircle, Eye, EyeSlash, Newspaper, Plus, Trash, WarningCircle, X } from '@phosphor-icons/react';
import { useStore } from '../store';
import { api } from '../api';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { Switch } from '@/components/ui/switch';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { cn } from '@/lib/utils';
import type { BriefingPrefs, Half, NewsPrefs, SectionName, Topic } from '../types';
import { ProgressPanel } from './TodayView';

/**
 * Briefing & calendar settings.
 *
 * Everything the morning briefing is told about you, and every calendar it
 * reads. The topics are the part worth fiddling with: they go into the prompt
 * verbatim, so "Kubernetes and Postgres tooling releases" gets you better
 * mornings than "tech". Standing instructions are the other half — the
 * place "I moved on from X" goes.
 */
/** Both the collector and the briefing stop here; the server enforces the same number. */
const MAX_ITEMS = 50;
const TONES: { value: BriefingPrefs['tone']; label: string; hint: string }[] = [
  { value: 'warm', label: 'Warm', hint: 'Like a friend who respects your time' },
  { value: 'plain', label: 'Plain', hint: 'Neutral, no flourish' },
  { value: 'blunt', label: 'Blunt', hint: 'Short sentences, no softening' },
  { value: 'playful', label: 'Playful', hint: 'Light, without being silly' },
];

/** Starting points, so an empty topic list is never a blank page. */
const SUGGESTED: Topic[] = [
  { text: 'AI and developer tools', half: 'tech' },
  { text: 'open source', half: 'tech' },
  { text: 'web development', half: 'tech' },
  { text: 'science', half: 'tech' },
  { text: 'cybersecurity and breaches', half: 'tech' },
  { text: 'significant world news', half: 'world' },
  { text: 'national news and politics', half: 'world' },
  { text: 'business and markets', half: 'world' },
  { text: 'weather warnings for my area', half: 'world' },
];

const SECTION_LABEL: Record<SectionName, string> = {
  quest: "Today's quest",
  yesterday: 'Yesterday',
  focus: 'Focus',
  learn: 'Learn',
  tech: 'In tech',
  world: 'In the world',
  reflect: 'Reflect',
  progress: 'Progress',
};

const MODELS = [
  { value: '', label: 'Console default' },
  { value: 'opus', label: 'Opus — best writing, slowest' },
  { value: 'sonnet', label: 'Sonnet — quicker, cheaper' },
  { value: 'haiku', label: 'Haiku — fastest, thinnest' },
];
const EFFORTS = [
  { value: '', label: 'Console default' },
  { value: 'low', label: 'Low' },
  { value: 'medium', label: 'Medium' },
  { value: 'high', label: 'High' },
];

function Section({ title, hint, children }: { title: string; hint?: string; children: React.ReactNode }) {
  return (
    <section className="rounded-xl border border-border bg-card">
      <header className="border-b border-border px-4 py-3">
        <h2 className="text-sm font-semibold">{title}</h2>
        {hint && <p className="text-xs text-muted-foreground">{hint}</p>}
      </header>
      <div className="space-y-4 px-4 py-4">{children}</div>
    </section>
  );
}

/** The rear-view mirror: a streak counter with no history behind it is a score, not progress. */
function QuestHistory() {
  const [data, setData] = useState<{ entries: { date: string; title: string | null; quest: { done_at: number | null } | null }[]; streak: number; done30: number } | null>(null);
  useEffect(() => {
    let alive = true;
    fetch('/api/briefing/history?days=30', { credentials: 'same-origin' })
      .then((r) => r.json())
      .then((d) => alive && setData(d))
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, []);
  if (!data) return <p className="text-sm text-muted-foreground">Loading…</p>;
  if (!data.entries.length) return <p className="text-sm text-muted-foreground">No briefings yet — the first one is written tomorrow morning.</p>;
  const days = [...data.entries].reverse();
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap gap-1">
        {days.map((e) => (
          <span
            key={e.date}
            title={`${e.date}${e.title ? ` · ${e.title}` : ''}${e.quest?.done_at ? ' · quest done' : ''}`}
            className={cn('size-4 rounded-sm', e.quest?.done_at ? 'bg-primary' : 'bg-secondary')}
          />
        ))}
      </div>
      <p className="text-sm text-muted-foreground">
        <b className="text-foreground">{data.streak}</b>-day streak · <b className="text-foreground">{data.done30}</b> quests finished in the last 30 days
      </p>
    </div>
  );
}

/**
 * Standing instructions the briefing reads every morning, newest first. The
 * answer to "I told it and it did not listen": a chat never reaches the
 * briefing; these do. The box on Today adds one too; this is where they are
 * managed.
 */
function SteerSection() {
  const state = useStore((s) => s.briefing);
  const addNote = useStore((s) => s.addBriefingNote);
  const removeNote = useStore((s) => s.removeBriefingNote);
  const [note, setNote] = useState('');
  const notes = state?.notes ?? [];
  return (
    <Section title="Standing instructions" hint="Read by every briefing from the day you write them. They outrank old todos, ratings and earlier briefings — “I have moved on from X” goes here.">
      {notes.length === 0 && <span className="text-xs text-muted-foreground">None yet — the box on Today adds one too.</span>}
      <ul className="space-y-1">
        {notes.map((n) => (
          <li key={n.id} className="flex items-start gap-2 rounded-lg border border-border px-3 py-2 text-sm">
            <span className="mono mt-0.5 shrink-0 text-[11px] text-muted-foreground">{n.date}</span>
            <span className="min-w-0 flex-1">{n.text}</span>
            <button onClick={() => void removeNote(n.id)} aria-label={`Forget "${n.text}"`} className="grid size-6 shrink-0 place-items-center rounded text-muted-foreground hover:text-destructive touch:size-9">
              <Trash size={13} />
            </button>
          </li>
        ))}
      </ul>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          const v = note.trim();
          if (!v) return;
          void addNote(v);
          setNote('');
        }}
        className="flex gap-2"
      >
        <Input value={note} onChange={(e) => setNote(e.target.value)} placeholder="e.g. Quests should be about the test suite until coverage passes 80%" aria-label="New standing instruction" className="flex-1" />
        <Button type="submit" size="sm" variant="secondary" disabled={!note.trim()}>
          <Plus size={14} /> Add
        </Button>
      </form>
    </Section>
  );
}

/**
 * The news collector: when it runs, how much it gathers, what it is told, and
 * how the last run went. Its topics default to the briefing's so the two do
 * not drift; the instructions are the editable part of its prompt.
 */
function NewsCollectorSection({ onSaved }: { onSaved: () => void }) {
  const np = useStore((s) => s.newsPrefs);
  const load = useStore((s) => s.loadNewsPrefs);
  const save = useStore((s) => s.saveNewsPrefs);
  const status = useStore((s) => s.newsStatus);
  const loadStatus = useStore((s) => s.loadNewsStatus);
  const collect = useStore((s) => s.collectNews);
  const openNews = useStore((s) => s.openNews);
  const [instructions, setInstructions] = useState('');
  const [topic, setTopic] = useState('');
  const [topicHalf, setTopicHalf] = useState<Half>('tech');
  const [preview, setPreview] = useState<{ tech: { lanes: number; prompt: string } | null; world: { lanes: number; prompt: string } | null } | null>(null);

  useEffect(() => {
    void load();
    void loadStatus();
  }, [load, loadStatus]);
  useEffect(() => {
    if (np) setInstructions(np.instructions);
  }, [np?.instructions]);

  if (!np) return <Section title="News collector"><p className="text-sm text-muted-foreground">Loading…</p></Section>;

  async function patch(p: Partial<NewsPrefs>) {
    try {
      await save(p);
      onSaved();
      setPreview(null);
    } catch {
      // the toast carries the reason
    }
  }
  const run = status?.run;
  const max = np.maxItems ?? MAX_ITEMS;
  const topics = np.useBriefingTopics ? (np.effectiveTopics ?? []) : np.topics;
  const lanes = (half: Half, count: number) => {
    const n = topics.filter((t) => t.half === half).length;
    if (!n || count <= 0) return 0;
    const calls = Math.max(1, Math.ceil(count / 12));
    return calls < n ? calls : n * Math.ceil(Math.ceil(count / n) / 12);
  };
  const calls = lanes('tech', np.techCount) + lanes('world', np.worldCount);
  const clock = (ts: number) => new Date(ts).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });

  return (
    <Section title="News collector" hint="A scheduled agent: one web search per topic, once a day, everything it finds written to one markdown file per day. The briefing picks from that file instead of searching.">
      <label className="flex items-center justify-between gap-4 rounded-lg border border-border px-3 py-2.5">
        <span className="text-sm">
          Collect every day
          <span className="block text-xs text-muted-foreground">Off means the briefing searches on its own again, with about ten items a half.</span>
        </span>
        <Switch checked={np.enabled} onCheckedChange={(v) => void patch({ enabled: v })} />
      </label>
      <div className="grid gap-3 sm:grid-cols-3">
        <label className="space-y-1 text-sm">
          <span className="text-xs text-muted-foreground">Runs at (hour)</span>
          <Input type="number" min={0} max={23} value={np.hour} onChange={(e) => void patch({ hour: Number(e.target.value) })} />
        </label>
        <label className="space-y-1 text-sm">
          <span className="text-xs text-muted-foreground">Tech items per day</span>
          <Input type="number" min={1} max={max} value={np.techCount} onChange={(e) => void patch({ techCount: Number(e.target.value) })} />
        </label>
        <label className="space-y-1 text-sm">
          <span className="text-xs text-muted-foreground">World items per day</span>
          <Input type="number" min={0} max={max} value={np.worldCount} onChange={(e) => void patch({ worldCount: Number(e.target.value) })} />
        </label>
      </div>
      <p className="text-[11px] text-muted-foreground">
        About {calls} search call{calls === 1 ? '' : 's'} a run at these counts, two at a time — ten to twenty minutes. The briefing waits for it when it is
        scheduled earlier. Files land in <code className="mono">{np.dir}</code>.
      </p>

      <label className="flex items-center justify-between gap-4 rounded-lg border border-border px-3 py-2.5">
        <span className="text-sm">
          Use the briefing's topics
          <span className="block text-xs text-muted-foreground">Off gives the collector its own list, so it can cast wider than the briefing.</span>
        </span>
        <Switch checked={np.useBriefingTopics} onCheckedChange={(v) => void patch({ useBriefingTopics: v })} />
      </label>
      {!np.useBriefingTopics && (
        <div className="space-y-2">
          {(['tech', 'world'] as Half[]).map((half) => (
            <div key={half} className="space-y-1.5">
              <div className="text-[11px] tracking-wide text-muted-foreground uppercase">{half === 'tech' ? 'In tech' : 'In the world'}</div>
              <div className="flex flex-wrap gap-1.5">
                {np.topics.filter((t) => t.half === half).length === 0 && (
                  <span className="text-xs text-muted-foreground">Nothing here — this half collects nothing.</span>
                )}
                {np.topics
                  .filter((t) => t.half === half)
                  .map((t) => (
                    <span key={t.text} className="inline-flex items-center gap-1 rounded-full border border-border bg-secondary/60 py-1 pr-1 pl-3 text-xs">
                      {t.text}
                      <button
                        onClick={() => void patch({ topics: np.topics.map((x) => (x.text === t.text ? { ...x, half: half === 'tech' ? 'world' : 'tech' } : x)) })}
                        aria-label={`Move ${t.text} to ${half === 'tech' ? 'world' : 'tech'}`}
                        className="grid size-5 place-items-center rounded-full text-muted-foreground hover:text-foreground touch:size-8"
                      >
                        <ArrowsLeftRight size={11} />
                      </button>
                      <button
                        onClick={() => void patch({ topics: np.topics.filter((x) => x.text !== t.text) })}
                        aria-label={`Stop collecting ${t.text}`}
                        className="grid size-5 place-items-center rounded-full text-muted-foreground hover:text-destructive touch:size-8"
                      >
                        <X size={11} />
                      </button>
                    </span>
                  ))}
              </div>
            </div>
          ))}
          <form
            onSubmit={(e) => {
              e.preventDefault();
              const text = topic.trim();
              if (!text || np.topics.some((x) => x.text === text)) return;
              void patch({ topics: [...np.topics, { text, half: topicHalf }] });
              setTopic('');
            }}
            className="flex flex-wrap gap-2"
          >
            <Input value={topic} onChange={(e) => setTopic(e.target.value)} placeholder="Add a topic…" aria-label="New collector topic" className="min-w-[160px] flex-1" />
            <Select value={topicHalf} onValueChange={(v) => setTopicHalf(v as Half)}>
              <SelectTrigger aria-label="Which half" className="w-[130px]">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="tech">In tech</SelectItem>
                <SelectItem value="world">In the world</SelectItem>
              </SelectContent>
            </Select>
            <Button type="submit" size="sm" disabled={!topic.trim()}>
              <Plus size={14} /> Add
            </Button>
          </form>
          {np.topics.length === 0 && (np.effectiveTopics?.length ?? 0) > 0 && (
            <Button variant="ghost" size="sm" onClick={() => void patch({ topics: np.effectiveTopics })}>
              Start from the briefing's topics
            </Button>
          )}
        </div>
      )}

      <div className="space-y-1">
        <div className="flex items-center justify-between gap-2">
          <span className="text-xs text-muted-foreground">Instructions — the part of its prompt you can rewrite</span>
          {np.instructions !== np.defaultInstructions && (
            <button onClick={() => void patch({ instructions: '' })} className="text-[11px] text-muted-foreground hover:text-foreground">
              Reset to default
            </button>
          )}
        </div>
        <Textarea
          rows={7}
          value={instructions}
          onChange={(e) => setInstructions(e.target.value)}
          onBlur={() => instructions.trim() && instructions !== np.instructions && void patch({ instructions })}
          className="mono text-xs"
        />
        <p className="text-[11px] text-muted-foreground">
          Likes and dislikes go here: “more on Rust and Zig”, “skip celebrity news”, “local politics only when it affects transport”. The topics, the sources,
          the icon list and the JSON it must return are added around this by the console and cannot be edited away.
        </p>
      </div>
      <div className="space-y-2">
        <Button
          variant="ghost"
          size="sm"
          onClick={() => void api.get<NonNullable<typeof preview>>('/api/news/prompt').then(setPreview).catch(() => setPreview(null))}
        >
          {preview ? 'Refresh the preview' : 'Preview the prompt'}
        </Button>
        {preview &&
          (['tech', 'world'] as const).map((half) => {
            const sample = preview[half];
            if (!sample) return null;
            return (
              <details key={half} className="rounded-lg border border-border px-3 py-2 text-sm">
                <summary className="cursor-pointer text-muted-foreground">
                  {half === 'tech' ? 'Tech' : 'World'} — first of {sample.lanes} lane{sample.lanes === 1 ? '' : 's'}
                </summary>
                <pre className="mono mt-2 max-h-80 overflow-auto rounded-md bg-secondary/40 p-3 text-[11px] whitespace-pre-wrap">{sample.prompt}</pre>
              </details>
            );
          })}
      </div>

      <div className="grid gap-3 sm:grid-cols-2">
        <div className="space-y-1">
          <span className="text-xs text-muted-foreground">Model</span>
          <Select value={np.model} onValueChange={(v) => void patch({ model: v })}>
            <SelectTrigger aria-label="Collector model"><SelectValue /></SelectTrigger>
            <SelectContent>
              {MODELS.map((m) => (<SelectItem key={m.value || 'default'} value={m.value}>{m.label}</SelectItem>))}
            </SelectContent>
          </Select>
        </div>
        <div className="space-y-1">
          <span className="text-xs text-muted-foreground">Effort</span>
          <Select value={np.effort} onValueChange={(v) => void patch({ effort: v })}>
            <SelectTrigger aria-label="Collector effort"><SelectValue /></SelectTrigger>
            <SelectContent>
              {EFFORTS.map((m) => (<SelectItem key={m.value || 'default'} value={m.value}>{m.label}</SelectItem>))}
            </SelectContent>
          </Select>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-2 rounded-lg border border-border px-3 py-2.5 text-sm">
        <span className="min-w-0 flex-1 text-xs text-muted-foreground">
          {status?.running || run?.status === 'running' ? (
            <>Collecting now{run?.started_at ? ` — started ${clock(run.started_at)}` : ''}.</>
          ) : run ? (
            <>
              Last run {run.date}: {run.status === 'ready' ? `${run.tech_count} tech, ${run.world_count} world` : 'failed'}
              {run.finished_at ? ` at ${clock(run.finished_at)}` : ''}
              {run.error ? ` — ${run.error}` : ''}.
            </>
          ) : (
            <>Has not run yet.</>
          )}
          {status?.nextRunAt && np.enabled ? ` Next at ${clock(status.nextRunAt)}.` : ''}
        </span>
        <Button variant="secondary" size="sm" onClick={() => void collect({ force: true })} disabled={!!status?.running}>
          <ArrowClockwise size={14} className={status?.running ? 'animate-spin' : undefined} /> Collect now
        </Button>
        <Button variant="ghost" size="sm" onClick={() => openNews()}>
          <Newspaper size={14} /> Open the archive
        </Button>
      </div>
    </Section>
  );
}

export default function BriefingSettings() {
  const prefs = useStore((s) => s.briefingPrefs);
  const load = useStore((s) => s.loadBriefingPrefs);
  const save = useStore((s) => s.saveBriefingPrefs);
  const feeds = useStore((s) => s.calendarFeeds);
  const loadFeeds = useStore((s) => s.loadCalendarFeeds);
  const addFeed = useStore((s) => s.addCalendarFeed);
  const removeFeed = useStore((s) => s.removeCalendarFeed);
  const refreshCalendars = useStore((s) => s.refreshCalendars);
  const syncing = useStore((s) => s.syncingCalendars);
  const refreshMinutes = useStore((s) => s.calendarRefreshMinutes);
  const regenerate = useStore((s) => s.regenerateBriefing);

  useEffect(() => {
    void load();
    void loadFeeds();
  }, [load, loadFeeds]);

  const [topic, setTopic] = useState('');
  const [topicHalf, setTopicHalf] = useState<Half>('tech');
  const [pref, setPref] = useState('');
  const [block, setBlock] = useState('');
  const saveCalendar = useStore((s) => s.saveCalendarSettings);
  const [feedUrl, setFeedUrl] = useState('');
  const [feedBusy, setFeedBusy] = useState(false);
  const [feedError, setFeedError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [about, setAbout] = useState('');
  const [goals, setGoals] = useState('');

  useEffect(() => {
    if (prefs) {
      setAbout(prefs.about);
      setGoals(prefs.goals);
    }
  }, [prefs]);

  if (!prefs) {
    return <div className="grid h-full place-items-center text-sm text-muted-foreground">Loading settings…</div>;
  }

  function flash() {
    setSaved(true);
    setTimeout(() => setSaved(false), 1600);
  }

  // The store raises a toast; this is the in-place confirmation next to the
  // control you actually touched, so you never wonder whether it took.
  async function patch(p: Partial<BriefingPrefs>) {
    try {
      await save(p);
      flash();
    } catch {
      // the toast carries the reason
    }
  }

  function addTopic(t: Topic) {
    const text = t.text.trim();
    if (!text || prefs!.topics.some((x) => x.text === text)) return;
    void patch({ topics: [...prefs!.topics, { text, half: t.half }] });
    setTopic('');
  }

  async function submitFeed(e: FormEvent) {
    e.preventDefault();
    const url = feedUrl.trim();
    if (!url) return;
    setFeedBusy(true);
    setFeedError(null);
    try {
      await addFeed(url);
      setFeedUrl('');
    } catch (err) {
      setFeedError(err instanceof Error ? err.message : String(err));
    } finally {
      setFeedBusy(false);
    }
  }

  return (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto max-w-3xl space-y-6 px-4 py-6 safe-b">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <h1 className="serif text-2xl font-semibold">Briefing &amp; calendar</h1>
            <p className="text-sm text-muted-foreground">What the morning briefing knows, watches and sounds like.</p>
          </div>
          <span className={cn('flex items-center gap-1 text-xs text-primary transition-opacity', saved ? 'opacity-100' : 'opacity-0')}>
            <CheckCircle size={13} weight="fill" /> Saved
          </span>
        </div>

        <Section title="What to watch" hint="Goes into the prompt as written. Be specific — “Kubernetes and Postgres tooling releases” beats “tech”.">
          {(['tech', 'world'] as Half[]).map((half) => (
            <div key={half} className="space-y-1.5">
              <div className="text-[11px] tracking-wide text-muted-foreground uppercase">{half === 'tech' ? 'In tech' : 'In the world'}</div>
              <div className="flex flex-wrap gap-1.5">
                {prefs.topics.filter((t) => t.half === half).length === 0 && (
                  <span className="text-xs text-muted-foreground">Nothing here — this half will be empty.</span>
                )}
                {prefs.topics
                  .filter((t) => t.half === half)
                  .map((t) => (
                    <span key={t.text} className="inline-flex items-center gap-1 rounded-full border border-border bg-secondary/60 py-1 pr-1 pl-3 text-xs">
                      {t.text}
                      {/* one tap moves a topic to the other half — the model used to guess */}
                      <button
                        onClick={() =>
                          void patch({
                            topics: prefs.topics.map((x) => (x.text === t.text ? { ...x, half: half === 'tech' ? 'world' : 'tech' } : x)),
                          })
                        }
                        aria-label={`Move ${t.text} to ${half === 'tech' ? 'world' : 'tech'}`}
                        title={`Move to ${half === 'tech' ? 'In the world' : 'In tech'}`}
                        className="grid size-5 place-items-center rounded-full text-muted-foreground hover:text-foreground touch:size-8"
                      >
                        <ArrowsLeftRight size={11} />
                      </button>
                      <button
                        onClick={() => void patch({ topics: prefs.topics.filter((x) => x.text !== t.text) })}
                        aria-label={`Stop watching ${t.text}`}
                        className="grid size-5 place-items-center rounded-full text-muted-foreground hover:text-destructive touch:size-8"
                      >
                        <X size={11} />
                      </button>
                    </span>
                  ))}
              </div>
            </div>
          ))}
          <form
            onSubmit={(e) => {
              e.preventDefault();
              addTopic({ text: topic, half: topicHalf });
            }}
            className="flex flex-wrap gap-2"
          >
            <Input value={topic} onChange={(e) => setTopic(e.target.value)} placeholder="Add a topic…" aria-label="New topic" className="min-w-[160px] flex-1" />
            <Select value={topicHalf} onValueChange={(v) => setTopicHalf(v as Half)}>
              <SelectTrigger aria-label="Which half" className="w-[130px]">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="tech">In tech</SelectItem>
                <SelectItem value="world">In the world</SelectItem>
              </SelectContent>
            </Select>
            <Button type="submit" size="sm" disabled={!topic.trim()}>
              <Plus size={14} /> Add
            </Button>
          </form>
          {SUGGESTED.some((sg) => !prefs.topics.some((t) => t.text === sg.text)) && (
            <div className="flex flex-wrap gap-1.5">
              <span className="self-center text-[11px] text-muted-foreground">Try:</span>
              {SUGGESTED.filter((sg) => !prefs.topics.some((t) => t.text === sg.text))
                .slice(0, 6)
                .map((sg) => (
                  <button
                    key={sg.text}
                    onClick={() => addTopic(sg)}
                    className="rounded-full border border-dashed border-border px-2.5 py-1 text-[11px] text-muted-foreground hover:text-foreground"
                  >
                    + {sg.text}
                  </button>
                ))}
            </div>
          )}
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="space-y-1 text-sm">
              <span className="text-xs text-muted-foreground">Tech items shown in the briefing</span>
              <Input
                type="number"
                min={1}
                max={MAX_ITEMS}
                value={prefs.techCount}
                onChange={(e) => void patch({ techCount: Number(e.target.value) })}
              />
            </label>
            <label className="space-y-1 text-sm">
              <span className="text-xs text-muted-foreground">World items shown — 0 turns that half off</span>
              <Input
                type="number"
                min={0}
                max={MAX_ITEMS}
                value={prefs.worldCount}
                onChange={(e) => void patch({ worldCount: Number(e.target.value) })}
              />
            </label>
          </div>
          <p className="text-[11px] text-muted-foreground">
            Up to {MAX_ITEMS} a half. With the news collector on, the briefing shows its picks first and the rest of the day's file behind a fold;
            how many the collector gathers is its own setting below. Without it, one search call cannot carry more than about ten.
          </p>
        </Section>

        <SteerSection />

        <NewsCollectorSection onSaved={flash} />

        <Section title="Who it is writing for" hint="The coach needs to know you, or the nudge has nothing to aim at.">
          <label className="block space-y-1">
            <span className="text-xs text-muted-foreground">About you</span>
            <Textarea
              rows={3}
              value={about}
              onChange={(e) => setAbout(e.target.value)}
              onBlur={() => about !== prefs.about && void patch({ about })}
              placeholder="Backend developer, maintaining a small open-source library, learning Rust…"
            />
          </label>
          <label className="block space-y-1">
            <span className="text-xs text-muted-foreground">What you are working toward</span>
            <Textarea
              rows={3}
              value={goals}
              onChange={(e) => setGoals(e.target.value)}
              onBlur={() => goals !== prefs.goals && void patch({ goals })}
              placeholder="Ship weather-app v1, cut the acme-api test time in half, read for 20 minutes a day…"
            />
          </label>
        </Section>

        <Section title="Delivery">
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="space-y-1 text-sm">
              <span className="text-xs text-muted-foreground">Written at</span>
              <Input type="number" min={0} max={23} value={prefs.hour} onChange={(e) => void patch({ hour: Number(e.target.value) })} />
            </label>
            <label className="space-y-1 text-sm">
              <span className="text-xs text-muted-foreground">Timezone</span>
              <Input value={prefs.timezone} onChange={(e) => void patch({ timezone: e.target.value })} placeholder="server time zone, e.g. Europe/Berlin" />
            </label>
          </div>
          <div className="space-y-1">
            <span className="text-xs text-muted-foreground">Tone</span>
            <Select value={prefs.tone} onValueChange={(v) => void patch({ tone: v as BriefingPrefs['tone'] })}>
              <SelectTrigger aria-label="Tone">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {TONES.map((t) => (
                  <SelectItem key={t.value} value={t.value}>
                    {t.label} — {t.hint}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <label className="flex items-center justify-between gap-4 rounded-lg border border-border px-3 py-2.5">
            <span className="text-sm">
              Open it automatically
              <span className="block text-xs text-muted-foreground">Once a day, when you land on Today. Off means it waits behind the dot.</span>
            </span>
            <Switch checked={prefs.autoOpen} onCheckedChange={(v) => void patch({ autoOpen: v })} />
          </label>
          <Button variant="secondary" size="sm" onClick={() => void regenerate()}>
            <ArrowsClockwise size={14} /> Rewrite today's briefing with these settings
          </Button>
        </Section>

        <Section title="Sources" hint="Outlets to lean on, and outlets never to cite.">
          {(['preferredSources', 'blockedSources'] as const).map((key) => {
            const list = prefs[key];
            const isBlock = key === 'blockedSources';
            const value = isBlock ? block : pref;
            const setValue = isBlock ? setBlock : setPref;
            return (
              <div key={key} className="space-y-1.5">
                <div className="text-[11px] tracking-wide text-muted-foreground uppercase">{isBlock ? 'Never cite' : 'Prefer'}</div>
                <div className="flex flex-wrap gap-1.5">
                  {list.length === 0 && <span className="text-xs text-muted-foreground">None.</span>}
                  {list.map((srcName) => (
                    <span key={srcName} className="inline-flex items-center gap-1 rounded-full border border-border bg-secondary/60 py-1 pr-1 pl-3 text-xs">
                      {srcName}
                      <button
                        onClick={() => void patch({ [key]: list.filter((x) => x !== srcName) } as Partial<BriefingPrefs>)}
                        aria-label={`Remove ${srcName}`}
                        className="grid size-5 place-items-center rounded-full text-muted-foreground hover:text-destructive touch:size-8"
                      >
                        <X size={11} />
                      </button>
                    </span>
                  ))}
                </div>
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    const v = value.trim();
                    if (!v || list.includes(v)) return;
                    void patch({ [key]: [...list, v] } as Partial<BriefingPrefs>);
                    setValue('');
                  }}
                  className="flex gap-2"
                >
                  <Input value={value} onChange={(e) => setValue(e.target.value)} placeholder={isBlock ? 'e.g. tabloid.example' : 'e.g. arstechnica.com'} className="flex-1" />
                  <Button type="submit" size="sm" variant="secondary" disabled={!value.trim()}>
                    <Plus size={14} /> Add
                  </Button>
                </form>
              </div>
            );
          })}
        </Section>

        <Section title="The quest" hint="The one thing a day. Turning it off leaves the briefing as a digest.">
          <label className="flex items-center justify-between gap-4 rounded-lg border border-border px-3 py-2.5">
            <span className="text-sm">Include a daily quest</span>
            <Switch checked={prefs.quest.enabled} onCheckedChange={(v) => void patch({ quest: { ...prefs.quest, enabled: v } })} />
          </label>
          <label className="space-y-1 text-sm">
            <span className="text-xs text-muted-foreground">Never longer than (minutes)</span>
            <Input
              type="number"
              min={5}
              max={240}
              value={prefs.quest.maxMinutes}
              onChange={(e) => void patch({ quest: { ...prefs.quest, maxMinutes: Number(e.target.value) } })}
            />
          </label>
        </Section>

        <Section title="Day by day" hint="The parts that are about you rather than the news. Each one feeds the next morning's briefing.">
          <label className="flex items-center justify-between gap-4 rounded-lg border border-border px-3 py-2.5">
            <span className="text-sm">
              A lesson every morning
              <span className="block text-xs text-muted-foreground">One concept or technique from your topics, never repeated within three weeks.</span>
            </span>
            <Switch checked={prefs.growth.learn} onCheckedChange={(v) => void patch({ growth: { ...prefs.growth, learn: v } })} />
          </label>
          <label className="flex items-center justify-between gap-4 rounded-lg border border-border px-3 py-2.5">
            <span className="text-sm">
              A question to answer
              <span className="block text-xs text-muted-foreground">What you write is read by the next briefing, which replies in a line. Stored here only.</span>
            </span>
            <Switch checked={prefs.growth.reflect} onCheckedChange={(v) => void patch({ growth: { ...prefs.growth, reflect: v } })} />
          </label>
          <p className="text-xs text-muted-foreground">
            Rating an item with the thumbs is always on: the next briefing is told what you wanted more and less of.
          </p>
        </Section>

        <Section title="The look" hint="Left to itself, the briefing picks its own colours and draws its own picture each morning. Pin one of these to keep a fixed colour instead.">
          <div className="flex flex-wrap gap-1.5">
            <button
              onClick={() => void patch({ theme: { ...prefs.theme, mode: 'daily' } })}
              aria-pressed={prefs.theme.mode === 'daily'}
              className={cn(
                'rounded-full border px-3 py-1.5 text-xs',
                prefs.theme.mode === 'daily' ? 'border-accent-foreground/60 bg-accent text-accent-foreground' : 'border-border text-muted-foreground',
              )}
            >
              Surprise me daily
            </button>
            {(prefs.themes ?? []).map((t) => (
              <button
                key={t}
                data-brief={t}
                onClick={() => void patch({ theme: { mode: 'fixed', fixed: t } })}
                aria-pressed={prefs.theme.mode === 'fixed' && prefs.theme.fixed === t}
                className={cn(
                  'inline-flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-xs capitalize',
                  prefs.theme.mode === 'fixed' && prefs.theme.fixed === t ? 'brief-border brief-bg' : 'border-border text-muted-foreground',
                )}
              >
                <span className="brief-dot size-2.5 rounded-full" />
                {t}
              </button>
            ))}
          </div>
        </Section>

        <Section title="Panels" hint="What appears in the briefing, and in what order.">
          {prefs.sections.map((name, i) => (
            <div key={name} className="flex items-center gap-2 rounded-lg border border-border px-3 py-2">
              <span className="flex-1 text-sm">{SECTION_LABEL[name]}</span>
              <Button
                variant="ghost"
                size="icon-sm"
                disabled={i === 0}
                aria-label={`Move ${SECTION_LABEL[name]} up`}
                onClick={() => {
                  const next = [...prefs.sections];
                  [next[i - 1], next[i]] = [next[i], next[i - 1]];
                  void patch({ sections: next });
                }}
              >
                ↑
              </Button>
              <Button
                variant="ghost"
                size="icon-sm"
                aria-label={`Hide ${SECTION_LABEL[name]}`}
                onClick={() => void patch({ sections: prefs.sections.filter((x) => x !== name) })}
              >
                <EyeSlash size={14} />
              </Button>
            </div>
          ))}
          {(prefs.sectionNames ?? []).filter((n) => !prefs.sections.includes(n)).map((name) => (
            <div key={name} className="flex items-center gap-2 rounded-lg border border-dashed border-border px-3 py-2 text-muted-foreground">
              <span className="flex-1 text-sm">{SECTION_LABEL[name]}</span>
              <Button variant="ghost" size="icon-sm" aria-label={`Show ${SECTION_LABEL[name]}`} onClick={() => void patch({ sections: [...prefs.sections, name] })}>
                <Eye size={14} />
              </Button>
            </div>
          ))}
        </Section>

        <Section title="What it costs" hint="Each briefing is one model call. With the collector on it reads the day's file and searches only for the lesson; the collector's own calls are set above.">
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1">
              <span className="text-xs text-muted-foreground">Model</span>
              <Select value={prefs.model} onValueChange={(v) => void patch({ model: v })}>
                <SelectTrigger aria-label="Model"><SelectValue /></SelectTrigger>
                <SelectContent>
                  {MODELS.map((m) => (<SelectItem key={m.value || 'default'} value={m.value}>{m.label}</SelectItem>))}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1">
              <span className="text-xs text-muted-foreground">Effort</span>
              <Select value={prefs.effort} onValueChange={(v) => void patch({ effort: v })}>
                <SelectTrigger aria-label="Effort"><SelectValue /></SelectTrigger>
                <SelectContent>
                  {EFFORTS.map((m) => (<SelectItem key={m.value || 'default'} value={m.value}>{m.label}</SelectItem>))}
                </SelectContent>
              </Select>
            </div>
          </div>
        </Section>

        <Section title="How it is going" hint="Quests finished, day by day, and what it all adds up to. The point of the thing.">
          <ProgressPanel />
          <QuestHistory />
        </Section>

        <Section title="Calendars" hint="Subscribed calendars are mirrored read-only and refresh on their own.">
          {feeds.length === 0 && <p className="text-sm text-muted-foreground">No calendars subscribed yet.</p>}
          {feeds.map((f) => (
            <div key={f.id} className="flex items-start gap-3 rounded-lg border border-border px-3 py-2.5">
              <div className="min-w-0 flex-1">
                <div className="text-sm font-medium">{f.label}</div>
                <div className="mono truncate text-[11px] text-muted-foreground">{f.hint}</div>
                {f.error ? (
                  <div className="mt-0.5 flex items-center gap-1 text-xs text-highlight">
                    <WarningCircle size={12} /> {f.error}
                  </div>
                ) : (
                  <div className="text-xs text-muted-foreground">
                    {f.events} events{f.at ? ` · checked ${new Date(f.at).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })}` : ''}
                  </div>
                )}
              </div>
              <button
                onClick={() => void removeFeed(f.id)}
                aria-label={`Unsubscribe from ${f.label}`}
                className="grid size-8 place-items-center rounded-md text-muted-foreground hover:text-destructive touch:size-10"
              >
                <Trash size={14} />
              </button>
            </div>
          ))}
          <form onSubmit={submitFeed} className="space-y-2">
            <Input
              value={feedUrl}
              onChange={(e) => setFeedUrl(e.target.value)}
              placeholder="https://…/basic.ics  or  webcal://…"
              aria-label="Calendar ICS URL"
              className="mono text-xs"
            />
            <div className="flex flex-wrap items-center gap-2">
              <Button type="submit" size="sm" disabled={!feedUrl.trim() || feedBusy}>
                <CalendarPlus size={14} /> {feedBusy ? 'Checking…' : 'Subscribe'}
              </Button>
              <Button type="button" variant="ghost" size="sm" onClick={() => void refreshCalendars()} disabled={syncing || !feeds.length}>
                <ArrowsClockwise size={14} className={cn(syncing && 'animate-spin')} /> Sync now
              </Button>
              {feeds.length > 0 && (
                <label className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
                  Refresh every
                  <Input
                    type="number"
                    min={5}
                    max={1440}
                    defaultValue={refreshMinutes || 30}
                    onBlur={(e) => void saveCalendar({ refreshMinutes: Number(e.target.value) })}
                    className="h-7 w-16 text-xs"
                    aria-label="Calendar refresh interval in minutes"
                  />
                  min
                </label>
              )}
            </div>
            {feedError && <p className="text-xs text-destructive">{feedError}</p>}
            <div className="space-y-1 text-[11px] text-muted-foreground">
              <p>
                <b>Google:</b> Settings → your calendar → Integrate calendar → <b>Secret address in iCal format</b>.
              </p>
              <p>
                <b>Apple:</b> iCloud only publishes a link for a <b>shared</b> calendar — right-click it → Share Calendar → Public Calendar, then paste
                the <code>webcal://</code> link here. A private iCloud calendar has no address to subscribe to.
              </p>
              <p>
                These links read the whole calendar without a login, so they are stored on the server (in its database, which is kept private to your
                user) and are never sent back to this page — you will only ever see the last few characters again.
              </p>
            </div>
          </form>
        </Section>
      </div>
    </div>
  );
}
