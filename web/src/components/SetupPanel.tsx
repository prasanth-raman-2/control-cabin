import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import { CircleNotch, FileText, FloppyDisk, Plus, Trash } from '@phosphor-icons/react';
import { api, apiError } from '../api';
import { useStore, type SetupTab } from '../store';
import { ConfirmDialog, TextPromptDialog } from './ui-dialogs';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/skeleton';
import { Textarea } from '@/components/ui/textarea';
import { cn } from '@/lib/utils';

const CodeEditor = lazy(() => import('./CodeEditor'));

type FileKind = 'skills' | 'agents' | 'commands';
interface Item {
  name: string;
  path: string;
  description: string | null;
  scope: 'user' | 'project';
  folder: string;
}
interface Listing {
  project: Item[];
  user: Item[];
  projectBase: string;
  userBase: string;
}

const WORDS: Record<FileKind, { one: string; help: string; template: (n: string) => string }> = {
  skills: {
    one: 'skill',
    help: 'A skill is a folder with SKILL.md: Claude reads its description and loads the rest when a task matches.',
    template: (n) => `---\nname: ${n}\ndescription: When Claude should use this skill, in one sentence.\n---\n\n# ${n}\n\nSteps, conventions and commands Claude should follow.\n`,
  },
  agents: {
    one: 'agent',
    help: 'A subagent Claude can hand work to: its own instructions, tools and (optionally) model.',
    template: (n) => `---\nname: ${n}\ndescription: When Claude should hand work to this agent.\ntools: Read, Grep, Glob, Bash\n---\n\nYou are a specialist in … Do … and report back …\n`,
  },
  commands: {
    one: 'slash command',
    help: 'A slash command is a saved prompt: type /name in a chat. $ARGUMENTS is replaced by what follows it.',
    template: () => `---\ndescription: What this command does.\nargument-hint: [what to pass]\n---\n\nDo the following for $ARGUMENTS:\n\n1. …\n`,
  },
};

const slug = (s: string) => s.trim().toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60);

function FilesPanel({ kind, dir }: { kind: FileKind; dir: string }) {
  const home = useStore((s) => s.home);
  const toast = useStore((s) => s.toast);
  const short = (p: string) => (home && p.startsWith(home) ? '~' + p.slice(home.length) : p);
  const [list, setList] = useState<Listing | null>(null);
  const [sel, setSel] = useState<{ path: string; label: string; isNew?: boolean } | null>(null);
  const [text, setText] = useState('');
  const [baseline, setBaseline] = useState('');
  const [busy, setBusy] = useState<'load' | 'save' | null>(null);
  const [naming, setNaming] = useState<'project' | 'user' | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [pendingOpen, setPendingOpen] = useState<Item | null>(null);
  const seq = useRef(0);
  const dirty = !!sel && text !== baseline;
  const w = WORDS[kind];

  async function load() {
    try {
      setList(await api.get<Listing>(`/api/setup/items?kind=${kind}&dir=${encodeURIComponent(dir)}`));
    } catch (e) {
      toast(apiError(e), 'error');
      setList({ project: [], user: [], projectBase: '', userBase: '' });
    }
  }
  useEffect(() => {
    setList(null);
    setSel(null);
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [kind, dir]);

  async function open(it: Item, force = false) {
    // unsaved edits: ask first (the dialog below calls back with force)
    if (dirty && !force) return setPendingOpen(it);
    const mine = ++seq.current;
    setSel({ path: it.path, label: it.name });
    setText('');
    setBaseline('');
    setBusy('load');
    try {
      const r = await api.get<{ content: string }>(`/api/setup/read?path=${encodeURIComponent(it.path)}`);
      if (mine !== seq.current) return;
      setText(r.content);
      setBaseline(r.content);
    } catch (e) {
      if (mine === seq.current) {
        toast(apiError(e), 'error');
        setSel(null);
      }
    } finally {
      if (mine === seq.current) setBusy(null);
    }
  }

  function create(name: string, scope: 'project' | 'user') {
    const n = slug(name);
    if (!n || !list) return;
    const base = scope === 'project' ? list.projectBase : list.userBase;
    const path = kind === 'skills' ? `${base}/${n}/SKILL.md` : `${base}/${n}.md`;
    if ([...list.project, ...list.user].some((i) => i.path === path)) return toast(`A ${w.one} named “${n}” already exists there.`, 'error');
    seq.current++;
    setSel({ path, label: n, isNew: true });
    setBaseline('');
    setText(w.template(n));
  }

  async function save() {
    if (!sel || !dirty || busy) return;
    setBusy('save');
    try {
      await api.send('PUT', '/api/config/file', { path: sel.path, content: text });
      setBaseline(text);
      setSel({ ...sel, isNew: false });
      toast(`Saved — Claude picks it up in new chats here`);
      await load();
    } catch (e) {
      toast(`Couldn’t save: ${apiError(e)}`, 'error');
    } finally {
      setBusy(null);
    }
  }

  async function remove() {
    if (!sel) return;
    try {
      if (kind === 'skills') await api.send('DELETE', '/api/config/skills', { path: sel.path });
      else await api.send('DELETE', '/api/config/file', { path: sel.path });
      setSel(null);
      await load();
    } catch (e) {
      toast(`Couldn’t delete: ${apiError(e)}`, 'error');
    }
  }

  const groups: { title: string; items: Item[] }[] = list
    ? [
        ...[...new Set(list.project.map((i) => i.folder))].map((f) => ({ title: `This folder${f === dir ? '' : ` · ${short(f)}`}`, items: list.project.filter((i) => i.folder === f) })),
        { title: 'All your projects', items: list.user },
      ]
    : [];

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3 md:flex-row">
      <div className={cn('min-h-0 shrink-0 overflow-y-auto md:w-72', sel && 'hidden md:block')}>
        <p className="mb-2 px-1 text-[12px] text-muted-foreground">{w.help}</p>
        <div className="mb-3 flex flex-wrap gap-1 px-1">
          <Button size="xs" variant="secondary" onClick={() => setNaming('project')} disabled={!list?.projectBase}>
            <Plus size={12} weight="bold" />
            New for this folder
          </Button>
          <Button size="xs" variant="ghost" onClick={() => setNaming('user')}>
            <Plus size={12} weight="bold" />
            For all projects
          </Button>
        </div>
        {!list ? (
          <div className="space-y-2 p-1">
            <Skeleton className="h-8 w-full" />
            <Skeleton className="h-8 w-3/4" />
          </div>
        ) : (
          groups.map((g) => (
            <div key={g.title} className="mb-3">
              <div className="mb-1 px-1 text-[11px] font-semibold tracking-wide text-muted-foreground uppercase">{g.title}</div>
              {g.items.length === 0 && <div className="px-1 text-xs text-muted-foreground">none</div>}
              {g.items.map((it) => (
                <button
                  key={it.path}
                  type="button"
                  onClick={() => void open(it)}
                  className={cn('mb-0.5 flex w-full items-start gap-2 rounded-md px-2 py-1.5 text-left hover:bg-accent', sel?.path === it.path && 'bg-accent text-accent-foreground')}
                >
                  <FileText size={14} className="mt-0.5 shrink-0 text-muted-foreground" />
                  <span className="min-w-0">
                    <span className="block truncate text-[13px]">{kind === 'commands' ? `/${it.name}` : it.name}</span>
                    {it.description && <span className="line-clamp-2 block text-[11px] text-muted-foreground">{it.description}</span>}
                  </span>
                </button>
              ))}
            </div>
          ))
        )}
      </div>
      <div className={cn('flex min-h-0 min-w-0 flex-1 flex-col rounded-lg border border-border', !sel && 'hidden md:flex')}>
        {!sel ? (
          <div className="m-auto max-w-sm p-6 text-center text-sm text-muted-foreground">Pick a {w.one} to read or edit, or make a new one.</div>
        ) : (
          <>
            <div className="flex items-center gap-1.5 border-b border-border px-2 py-1.5">
              <Button variant="ghost" size="xs" className="md:hidden" onClick={() => setSel(null)}>
                Back
              </Button>
              <span className="min-w-0 flex-1 truncate text-[13px]" title={sel.path}>
                {sel.label}
                <span className="mono ml-2 text-[11px] text-muted-foreground">{short(sel.path)}</span>
                {dirty && <span className="ml-2 text-[11px] text-highlight">unsaved</span>}
              </span>
              {!sel.isNew && (
                <Button variant="ghost" size="xs" onClick={() => setDeleting(true)}>
                  <Trash size={13} />
                  Delete
                </Button>
              )}
              <Button size="xs" onClick={() => void save()} disabled={!dirty || busy === 'save'}>
                {busy === 'save' ? <CircleNotch size={13} className="animate-spin" /> : <FloppyDisk size={13} />}
                Save
              </Button>
            </div>
            <div className="min-h-0 flex-1 overflow-hidden">
              {busy === 'load' ? (
                <div className="space-y-2 p-3">
                  <Skeleton className="h-3.5 w-2/3" />
                  <Skeleton className="h-3.5 w-1/2" />
                </div>
              ) : (
                <Suspense fallback={<div className="p-3 text-xs text-muted-foreground">loading editor…</div>}>
                  <CodeEditor value={text} onChange={setText} path={sel.path} readOnly={false} wrap onSave={() => void save()} className="h-full" />
                </Suspense>
              )}
            </div>
          </>
        )}
      </div>
      <TextPromptDialog
        open={!!naming}
        title={`New ${w.one}${naming === 'user' ? ' for all projects' : ' for this folder'}`}
        description={naming === 'user' ? `Saved in ${short(list?.userBase ?? '')}` : `Saved in ${short(list?.projectBase ?? '')}`}
        label="Name"
        placeholder={kind === 'commands' ? 'review-pr' : kind === 'agents' ? 'test-runner' : 'deploy-steps'}
        confirmLabel="Create"
        onOpenChange={(o) => !o && setNaming(null)}
        onConfirm={(v) => {
          const scope = naming ?? 'project';
          setNaming(null);
          create(v, scope);
        }}
      />
      <ConfirmDialog
        open={!!pendingOpen}
        title="Discard unsaved edits?"
        description="Your changes to this file have not been saved."
        confirmLabel="Discard"
        destructive
        onOpenChange={(o) => !o && setPendingOpen(null)}
        onConfirm={() => {
          const it = pendingOpen;
          setPendingOpen(null);
          if (it) void open(it, true);
        }}
      />
      <ConfirmDialog
        open={deleting}
        title={`Delete “${sel?.label ?? ''}”?`}
        description={kind === 'skills' ? 'The skill’s whole folder is removed from disk.' : 'The file is removed from disk.'}
        confirmLabel="Delete"
        destructive
        onOpenChange={setDeleting}
        onConfirm={() => {
          setDeleting(false);
          void remove();
        }}
      />
    </div>
  );
}

interface McpRow {
  name: string;
  scope: 'user' | 'local' | 'project';
  summary: string;
}
interface McpHealth {
  name: string;
  spec: string;
  status: string;
}

const SCOPE_LABEL: Record<McpRow['scope'], string> = {
  local: 'this folder, just you',
  project: 'this folder, shared (.mcp.json)',
  user: 'all your projects',
};

function McpPanel({ dir }: { dir: string }) {
  const toast = useStore((s) => s.toast);
  const [rows, setRows] = useState<McpRow[] | null>(null);
  const [health, setHealth] = useState<McpHealth[] | null>(null);
  const [checking, setChecking] = useState(false);
  const [removing, setRemoving] = useState<McpRow | null>(null);
  const [form, setForm] = useState({ name: '', scope: 'local', transport: 'stdio', command: '', args: '', url: '', env: '' });
  const [adding, setAdding] = useState(false);
  const [showForm, setShowForm] = useState(false);

  async function load(withHealth: boolean) {
    if (withHealth) setChecking(true);
    try {
      const r = await api.get<{ servers: McpRow[]; health: McpHealth[] | null; error?: string }>(
        `/api/setup/mcp?dir=${encodeURIComponent(dir)}${withHealth ? '&health=1' : ''}`,
      );
      setRows(r.servers);
      if (withHealth) setHealth(r.health);
      if (r.error) toast(`Health check: ${r.error}`, 'error');
    } catch (e) {
      toast(apiError(e), 'error');
      setRows([]);
    } finally {
      if (withHealth) setChecking(false);
    }
  }
  useEffect(() => {
    setRows(null);
    setHealth(null);
    void load(false).then(() => load(true));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dir]);

  async function add() {
    setAdding(true);
    try {
      await api.send('POST', '/api/setup/mcp', { dir, ...form });
      toast(`Added ${form.name} — new chats here will have it`);
      setShowForm(false);
      setForm({ ...form, name: '', command: '', args: '', url: '', env: '' });
      await load(true);
    } catch (e) {
      toast(apiError(e), 'error');
    } finally {
      setAdding(false);
    }
  }

  const statusOf = (name: string) => health?.find((h) => h.name === name)?.status ?? null;
  const extra = (health ?? []).filter((h) => !(rows ?? []).some((r) => r.name === h.name));

  return (
    <div className="min-h-0 flex-1 overflow-y-auto">
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <p className="min-w-0 flex-1 text-[12px] text-muted-foreground">
          MCP servers give Claude extra tools. Health is checked by connecting to each, as Claude Code does in this folder.
        </p>
        <Button size="xs" variant="ghost" onClick={() => void load(true)} disabled={checking}>
          {checking ? <CircleNotch size={12} className="animate-spin" /> : null}
          Check health
        </Button>
        <Button size="xs" variant="secondary" onClick={() => setShowForm(!showForm)}>
          <Plus size={12} weight="bold" />
          Add server
        </Button>
      </div>
      {showForm && (
        <div className="mb-4 grid gap-2 rounded-lg border border-border p-3 text-sm sm:grid-cols-2">
          <Input placeholder="name (e.g. postgres)" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
          <select className="h-9 rounded-md border border-input bg-background px-2 text-sm" value={form.scope} onChange={(e) => setForm({ ...form, scope: e.target.value })}>
            <option value="local">This folder, just me</option>
            <option value="project">This folder, shared in .mcp.json</option>
            <option value="user">All my projects</option>
          </select>
          <select className="h-9 rounded-md border border-input bg-background px-2 text-sm" value={form.transport} onChange={(e) => setForm({ ...form, transport: e.target.value })}>
            <option value="stdio">Runs a command (stdio)</option>
            <option value="http">Remote URL (http)</option>
            <option value="sse">Remote URL (sse)</option>
          </select>
          {form.transport === 'stdio' ? (
            <>
              <Input placeholder="command (e.g. npx)" value={form.command} onChange={(e) => setForm({ ...form, command: e.target.value })} />
              <Input className="sm:col-span-2" placeholder="arguments (e.g. -y @modelcontextprotocol/server-postgres postgres://…)" value={form.args} onChange={(e) => setForm({ ...form, args: e.target.value })} />
            </>
          ) : (
            <Input placeholder="https://…/mcp" value={form.url} onChange={(e) => setForm({ ...form, url: e.target.value })} />
          )}
          <Textarea className="min-h-14 sm:col-span-2" placeholder={'environment, one per line (KEY=value)'} value={form.env} onChange={(e) => setForm({ ...form, env: e.target.value })} />
          <div className="sm:col-span-2">
            <Button size="sm" onClick={() => void add()} disabled={adding || !form.name.trim() || (form.transport === 'stdio' ? !form.command.trim() : !form.url.trim())}>
              {adding && <CircleNotch size={13} className="animate-spin" />}
              Add
            </Button>
          </div>
        </div>
      )}
      {!rows ? (
        <Skeleton className="h-10 w-full" />
      ) : rows.length === 0 && extra.length === 0 ? (
        <div className="text-sm text-muted-foreground">No MCP servers configured for this folder.</div>
      ) : (
        <div className="divide-y divide-border rounded-lg border border-border">
          {[...rows.map((r) => ({ ...r, removable: true })), ...extra.map((h) => ({ name: h.name, scope: null, summary: h.spec, removable: false }))].map((r) => {
            const st = statusOf(r.name);
            const ok = st && /connected|✓/i.test(st);
            return (
              <div key={`${r.scope}:${r.name}`} className="flex items-center gap-3 px-3 py-2 text-sm">
                <span className={cn('size-2 shrink-0 rounded-full', !st ? 'bg-muted-foreground/40' : ok ? 'bg-primary' : 'bg-destructive')} />
                <div className="min-w-0 flex-1">
                  <div className="truncate font-medium">{r.name}</div>
                  <div className="mono truncate text-[11px] text-muted-foreground">{r.summary}</div>
                </div>
                <span className="hidden shrink-0 text-[11px] text-muted-foreground sm:inline">{r.scope ? SCOPE_LABEL[r.scope] : 'plugin / built in'}</span>
                <span className="w-28 shrink-0 truncate text-right text-[11px] text-muted-foreground" title={st ?? ''}>
                  {checking && !st ? 'checking…' : st ?? ''}
                </span>
                {r.removable && r.scope && (
                  <Button variant="ghost" size="icon-xs" aria-label={`Remove ${r.name}`} onClick={() => setRemoving(r as McpRow)}>
                    <Trash />
                  </Button>
                )}
              </div>
            );
          })}
        </div>
      )}
      <ConfirmDialog
        open={!!removing}
        title={`Remove ${removing?.name ?? ''}?`}
        description={removing ? `From “${SCOPE_LABEL[removing.scope]}”. Chats here lose its tools from their next start.` : ''}
        confirmLabel="Remove"
        destructive
        onOpenChange={(o) => !o && setRemoving(null)}
        onConfirm={() => {
          const r = removing;
          setRemoving(null);
          if (!r) return;
          void api
            .send('DELETE', '/api/setup/mcp', { dir, name: r.name, scope: r.scope })
            .then(() => load(true))
            .catch((e) => toast(apiError(e), 'error'));
        }}
      />
    </div>
  );
}

interface Loaded {
  found: boolean;
  at?: number;
  chatTitle?: string | null;
  model?: string | null;
  version?: string | null;
  tools?: string[];
  mcpServers?: { name: string; status: string }[];
  skills?: string[];
  agents?: string[];
  slashCommands?: string[];
  plugins?: string[];
}

function Chips({ title, items, mono }: { title: string; items?: string[]; mono?: boolean }) {
  if (!items?.length) return null;
  return (
    <div className="mb-4">
      <div className="mb-1.5 text-[11px] font-semibold tracking-wide text-muted-foreground uppercase">
        {title} · {items.length}
      </div>
      <div className="flex flex-wrap gap-1">
        {items.map((t) => (
          <span key={t} className={cn('rounded-md border border-border bg-card px-1.5 py-0.5 text-[11.5px]', mono && 'mono')}>
            {t}
          </span>
        ))}
      </div>
    </div>
  );
}

function LoadedPanel({ dir }: { dir: string }) {
  const [data, setData] = useState<Loaded | null>(null);
  useEffect(() => {
    setData(null);
    api
      .get<Loaded>(`/api/setup/loaded?dir=${encodeURIComponent(dir)}`)
      .then(setData)
      .catch(() => setData({ found: false }));
  }, [dir]);
  if (!data) return <Skeleton className="h-24 w-full" />;
  if (!data.found) return <div className="text-sm text-muted-foreground">No chat has started in this folder yet — start one and this shows exactly what Claude loaded.</div>;
  const builtIn = (data.tools ?? []).filter((t) => !t.startsWith('mcp__'));
  const mcpTools = (data.tools ?? []).filter((t) => t.startsWith('mcp__'));
  return (
    <div className="min-h-0 flex-1 overflow-y-auto text-sm">
      <p className="mb-4 text-[12px] text-muted-foreground">
        From the latest session here{data.chatTitle ? ` (“${data.chatTitle}”)` : ''}, {data.at ? new Date(data.at).toLocaleString() : ''}
        {data.model ? ` · ${data.model}` : ''}
        {data.version ? ` · Claude Code ${data.version}` : ''}.
      </p>
      {!!data.mcpServers?.length && (
        <div className="mb-4">
          <div className="mb-1.5 text-[11px] font-semibold tracking-wide text-muted-foreground uppercase">MCP servers · {data.mcpServers.length}</div>
          <div className="flex flex-wrap gap-1">
            {data.mcpServers.map((s) => (
              <span key={s.name} className="flex items-center gap-1.5 rounded-md border border-border bg-card px-1.5 py-0.5 text-[11.5px]">
                <span className={cn('size-1.5 rounded-full', s.status === 'connected' ? 'bg-primary' : 'bg-destructive')} />
                {s.name}
                <span className="text-muted-foreground">{s.status}</span>
              </span>
            ))}
          </div>
        </div>
      )}
      <Chips title="Skills" items={data.skills} />
      <Chips title="Agents" items={data.agents} />
      <Chips title="Slash commands" items={data.slashCommands?.map((c) => `/${c}`)} mono />
      <Chips title="Plugins" items={data.plugins} />
      <Chips title="Built-in tools" items={builtIn} mono />
      <Chips title="Tools from MCP servers" items={mcpTools.map((t) => t.replace(/^mcp__/, ''))} mono />
    </div>
  );
}

/** The non-memory tabs of the "Claude setup" dialog. */
export default function SetupPanel({ kind, dir }: { kind: Exclude<SetupTab, 'memory'>; dir: string }) {
  if (kind === 'mcp') return <McpPanel dir={dir} />;
  if (kind === 'loaded') return <LoadedPanel dir={dir} />;
  return <FilesPanel kind={kind} dir={dir} />;
}
