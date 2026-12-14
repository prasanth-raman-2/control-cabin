import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ArrowsClockwise, Check, Circle, CircleNotch, Files, FloppyDisk, Notebook, Plugs, Plus, Trash } from '@phosphor-icons/react';
import { api } from '../api';
import { useStore } from '../store';
import EmptyState from './EmptyState';
import { ConfirmDialog, TextPromptDialog } from './ui-dialogs';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Textarea } from '@/components/ui/textarea';
import { useSaveState } from '@/lib/useSaveState';
import { cn } from '@/lib/utils';

/* ---------- shared bits ---------- */

/** Success sentinel for the little status strings below each editor. */
const OK = 'ok:';
/** Radix Select forbids empty item values — this stands in for "" (user scope). */
const NO_DIR = '__none';

function useConfigRefresh(reload: () => void) {
  const version = useStore((s) => s.configVersion);
  useEffect(() => {
    reload();
  }, [version]);
}

function MonoEditor({
  value,
  onChange,
  placeholder,
  rows = 24,
}: {
  value: string;
  onChange: (v: string) => void;
  placeholder?: string;
  rows?: number;
}) {
  return (
    <div>
      <Textarea
        value={value}
        onChange={(e) => onChange(e.target.value)}
        spellCheck={false}
        placeholder={placeholder}
        rows={rows}
        className="mono resize-y rounded-lg p-3 text-[13px] leading-relaxed"
      />
      {/* G1: the gutter feel a bare textarea lacks, without a code-editor dependency */}
      <div className="mt-1 text-right text-[11px] tabular-nums text-muted-foreground">
        {value === '' ? 0 : value.split('\n').length} lines
      </div>
    </div>
  );
}

/**
 * G1: while the editor is dirty the bar rides the bottom of the scroll
 * container, so Save is reachable in a 300-line settings file.
 * G2: idle → saving → "Saved" (2s), the same beat as FilePanel and Settings.
 */
function SaveBar({
  onSave,
  onDelete,
  status,
  dirty,
}: {
  onSave: () => Promise<void> | void;
  onDelete?: () => void;
  status: string;
  dirty?: boolean;
}) {
  const ok = status.startsWith(OK);
  const save = useSaveState();
  return (
    <div
      className={cn(
        'mt-2 flex items-center gap-2',
        dirty && 'sticky bottom-0 z-30 border-t border-border bg-background/95 py-2 backdrop-blur',
      )}
    >
      <Button size="sm" onClick={() => void save.run(onSave)} disabled={save.state === 'saving'} className="font-semibold">
        {save.state === 'saving' ? (
          <CircleNotch size={14} className="animate-spin" />
        ) : save.state === 'saved' ? (
          <Check size={14} weight="bold" />
        ) : (
          <FloppyDisk size={14} />
        )}
        {save.state === 'saved' ? 'Saved' : 'Save'}
      </Button>
      {onDelete && (
        <Button size="sm" variant="destructive" onClick={onDelete}>
          <Trash size={14} />
          Delete
        </Button>
      )}
      {dirty && save.state === 'idle' && <span className="text-xs text-muted-foreground">unsaved changes</span>}
      {status && !ok && <span className="flex items-center gap-1.5 text-sm text-destructive">{status}</span>}
    </div>
  );
}

function useProjectDirs(): string[] {
  const projects = useStore((s) => s.projects);
  return useMemo(() => projects.map((p) => p.path).filter((p): p is string => !!p), [projects]);
}

function DirPicker({ dir, setDir, allowNone }: { dir: string; setDir: (d: string) => void; allowNone?: boolean }) {
  const dirs = useProjectDirs();
  return (
    <Select value={dir || NO_DIR} onValueChange={(v) => setDir(v === NO_DIR ? '' : v)}>
      <SelectTrigger size="sm" className="max-w-72" title={dir || 'user scope'}>
        <SelectValue placeholder="working directory" />
      </SelectTrigger>
      <SelectContent>
        {allowNone && <SelectItem value={NO_DIR}>— none (user scope) —</SelectItem>}
        {dirs.map((d) => (
          <SelectItem key={d} value={d}>
            {d}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

/* ---------- Settings ---------- */

function SettingsTab() {
  const [scope, setScope] = useState<'user' | 'project' | 'local'>('user');
  const [dir, setDir] = useState('');
  const [text, setText] = useState('');
  /** G1: what the file said when it was last loaded/saved — the dirty baseline. */
  const [loaded, setLoaded] = useState('');
  const [path, setPath] = useState('');
  const [status, setStatus] = useState('');
  const dirs = useProjectDirs();

  const load = useCallback(async () => {
    if (scope !== 'user' && !dir) return;
    try {
      const r = await api.get<{ path: string; content: string }>(
        `/api/config/settings?scope=${scope}${scope !== 'user' ? `&dir=${encodeURIComponent(dir)}` : ''}`,
      );
      setText(r.content);
      setLoaded(r.content);
      setPath(r.path);
      setStatus('');
    } catch (e: any) {
      setStatus(String(e.message));
    }
  }, [scope, dir]);

  useEffect(() => {
    if (scope !== 'user' && !dir && dirs.length) setDir(dirs[0]);
  }, [scope, dirs]);
  useEffect(() => {
    void load();
  }, [load]);
  useConfigRefresh(load);

  async function save() {
    try {
      JSON.parse(text);
    } catch (e: any) {
      setStatus(`invalid JSON: ${e.message}`);
      throw e; // the save bar must not claim success
    }
    try {
      await api.send('PUT', '/api/config/settings', { scope, dir: dir || undefined, content: text });
      setStatus('');
      setLoaded(text);
    } catch (e: any) {
      setStatus(String(e.message));
      throw e;
    }
  }

  return (
    <div>
      <div className="mb-3 flex flex-wrap items-center gap-2">
        {(['user', 'project', 'local'] as const).map((s) => (
          <Button
            key={s}
            size="sm"
            variant={scope === s ? 'secondary' : 'ghost'}
            onClick={() => setScope(s)}
            className={cn(scope === s && 'bg-accent text-accent-foreground')}
          >
            {s}
          </Button>
        ))}
        {scope !== 'user' && <DirPicker dir={dir} setDir={setDir} />}
        <span className="mono truncate text-xs text-muted-foreground">{path}</span>
      </div>
      <p className="mb-2 text-xs text-muted-foreground">
        Precedence: managed &gt; local &gt; project &gt; user. Keys: model, effortLevel, permissions {'{'}allow, deny, ask, defaultMode{'}'}, env, hooks, statusLine…
      </p>
      <MonoEditor value={text} onChange={setText} />
      <SaveBar onSave={save} status={status} dirty={text !== loaded} />
    </div>
  );
}

/* ---------- CLAUDE.md / prompts ---------- */

function ClaudeMdTab() {
  const [dir, setDir] = useState('');
  const [files, setFiles] = useState<{ id: string; path: string; exists: boolean; content: string | null }[]>([]);
  const [sel, setSel] = useState<string | null>(null);
  const [text, setText] = useState('');
  const [status, setStatus] = useState('');

  const load = useCallback(async () => {
    const r = await api.get<typeof files>(`/api/config/claudemd${dir ? `?dir=${encodeURIComponent(dir)}` : ''}`);
    setFiles(r);
  }, [dir]);
  useEffect(() => {
    void load();
  }, [load]);
  useConfigRefresh(load);

  const cur = files.find((f) => f.path === sel);

  return (
    <div className="flex min-h-full gap-4">
      <div className="w-72 shrink-0">
        <DirPicker dir={dir} setDir={setDir} allowNone />
        <div className="mt-2 space-y-1">
          {files.map((f) => (
            <button
              key={f.path}
              onClick={() => {
                setSel(f.path);
                setText(f.content ?? '');
                setStatus('');
              }}
              className={cn(
                'block w-full rounded-md px-3 py-1.5 text-left text-sm',
                sel === f.path ? 'bg-accent' : 'hover:bg-accent/50',
              )}
            >
              <span className={f.exists ? '' : 'text-muted-foreground italic'}>
                {f.id} {f.exists ? '' : '(create)'}
              </span>
              <div className="mono truncate text-[11px] text-muted-foreground">{f.path}</div>
            </button>
          ))}
        </div>
      </div>
      <div className="min-w-0 flex-1">
        {cur ? (
          <>
            <MonoEditor value={text} onChange={setText} placeholder={`# instructions for Claude\n\nwrite markdown here…`} />
            <SaveBar
              status={status}
              dirty={text !== (cur.content ?? '')}
              onSave={async () => {
                try {
                  await api.send('PUT', '/api/config/file', { path: cur.path, content: text });
                  setStatus('');
                  await load();
                } catch (e: any) {
                  setStatus(String(e.message));
                  throw e;
                }
              }}
              onDelete={
                cur.exists
                  ? async () => {
                      await api.send('DELETE', '/api/config/file', { path: cur.path });
                      setSel(null);
                      void load();
                    }
                  : undefined
              }
            />
          </>
        ) : (
          <div className="mt-8 text-center text-sm text-muted-foreground">Select a CLAUDE.md file. User-scope applies everywhere; project files live in the repo.</div>
        )}
      </div>
    </div>
  );
}

/* ---------- Skills & Agents (shared shape) ---------- */

const SKILL_TEMPLATE = `---
name: my-skill
description: One line saying when Claude should use this skill.
---

Instructions for the skill…
`;

const AGENT_TEMPLATE = `---
name: my-agent
description: When Claude should delegate to this subagent.
tools: Read, Grep, Glob, Bash
---

You are a specialist. Your role is to…
`;

/** A skill the CLI installed (from a plugin, or synced from claude.ai) — shown, never edited. */
interface ManagedItem {
  name: string;
  path: string;
  source: string;
  enabled: boolean;
}
type MdItem = { name: string; path: string; managed?: ManagedItem };

function MdCollectionTab({ kind }: { kind: 'skills' | 'agents' }) {
  const [dir, setDir] = useState('');
  const [lists, setLists] = useState<{ user: MdItem[]; project: MdItem[]; plugin?: ManagedItem[]; synced?: ManagedItem[] }>({ user: [], project: [] });
  const [sel, setSel] = useState<MdItem | null>(null);
  const [text, setText] = useState('');
  /** G1: dirty baseline — the file as it was last read from disk. */
  const [loaded, setLoaded] = useState('');
  const [status, setStatus] = useState('');
  const [creating, setCreating] = useState(false);
  const [newName, setNewName] = useState('');
  const [newScope, setNewScope] = useState<'user' | 'project'>('user');

  const load = useCallback(async () => {
    setLists(await api.get(`/api/config/${kind}${dir ? `?dir=${encodeURIComponent(dir)}` : ''}`));
  }, [kind, dir]);
  useEffect(() => {
    void load();
  }, [load]);
  useConfigRefresh(load);

  async function openItem(it: MdItem) {
    setSel(it);
    setStatus('');
    if (kind === 'skills') {
      const r = await api.get<{ content: string }>(`/api/config/skills/read?path=${encodeURIComponent(it.path)}`);
      setText(r.content);
      setLoaded(r.content);
    } else {
      const r = await api.get<{ content: string }>(`/api/config/skills/read?path=${encodeURIComponent(it.path)}`).catch(() => null);
      setText(r?.content ?? '');
      setLoaded(r?.content ?? '');
    }
  }

  async function create() {
    const body = { scope: newScope, dir: newScope === 'project' ? dir : undefined, name: newName, content: kind === 'skills' ? SKILL_TEMPLATE.replace('my-skill', newName) : AGENT_TEMPLATE.replace('my-agent', newName) };
    await api.send('POST', `/api/config/${kind}`, body);
    setCreating(false);
    setNewName('');
    void load();
  }

  const Section = ({ title, items, hideEmpty }: { title: string; items: MdItem[]; hideEmpty?: boolean }) =>
    hideEmpty && items.length === 0 ? null : (
      <div>
        <div className="mt-2 px-3 py-1 text-[11px] tracking-widest text-muted-foreground uppercase">{title}</div>
        {items.map((it) => (
          <button
            key={it.path}
            onClick={() => void openItem(it)}
            title={it.managed && !it.managed.enabled ? `${it.path}\n(plugin is turned off)` : it.path}
            className={cn(
              'flex w-full items-center gap-2 rounded-md px-3 py-1.5 text-left text-sm',
              sel?.path === it.path ? 'bg-accent' : 'hover:bg-accent/50',
              it.managed && !it.managed.enabled && 'text-muted-foreground',
            )}
          >
            <span className="min-w-0 flex-1 truncate">{it.name}</span>
            {it.managed && !it.managed.enabled && (
              <Badge variant="secondary" className="shrink-0 px-1.5 py-0 text-[10px] font-normal">
                off
              </Badge>
            )}
          </button>
        ))}
        {/* X3: the shared empty-state shape, at list-cell scale */}
        {items.length === 0 && <EmptyState compact icon={<Files size={20} />} title={`no ${title}`} />}
      </div>
    );

  // plugin skills, one group per plugin, the plugin prefix dropped from each row
  const pluginGroups = useMemo(() => {
    const groups = new Map<string, MdItem[]>();
    for (const m of lists.plugin ?? []) {
      const row = { name: m.name.slice(m.source.length + 1) || m.name, path: m.path, managed: m };
      groups.set(m.source, [...(groups.get(m.source) ?? []), row]);
    }
    return [...groups.entries()];
  }, [lists.plugin]);
  const synced = useMemo(() => (lists.synced ?? []).map((m) => ({ name: m.name, path: m.path, managed: m })), [lists.synced]);

  return (
    <div className="flex min-h-full gap-4">
      <div className="w-64 shrink-0">
        <div className="flex items-center gap-2">
          <DirPicker dir={dir} setDir={setDir} allowNone />
          <Button size="icon-sm" onClick={() => setCreating(true)} aria-label={`New ${kind === 'skills' ? 'skill' : 'agent'}`}>
            <Plus size={14} weight="bold" />
          </Button>
        </div>
        <Section title={`user ${kind}`} items={lists.user} />
        {dir && <Section title={`project ${kind}`} items={lists.project} />}
        {pluginGroups.map(([source, items]) => (
          <Section key={source} title={`plugin · ${source}`} items={items} />
        ))}
        <Section title="synced from claude.ai" items={synced} hideEmpty />
      </div>
      <div className="min-w-0 flex-1">
        {creating ? (
          <div className="max-w-md space-y-2">
            <Input
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
              placeholder={`${kind === 'skills' ? 'skill' : 'agent'}-name (kebab-case)`}
              className="bg-secondary"
            />
            <Select value={newScope} onValueChange={(v) => setNewScope(v as 'user' | 'project')}>
              <SelectTrigger size="sm">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="user">user (~/.claude/{kind})</SelectItem>
                <SelectItem value="project" disabled={!dir}>
                  project (.claude/{kind})
                </SelectItem>
              </SelectContent>
            </Select>
            <div className="flex gap-2">
              <Button size="sm" onClick={() => void create()}>
                Create
              </Button>
              <Button size="sm" variant="secondary" onClick={() => setCreating(false)}>
                Cancel
              </Button>
            </div>
          </div>
        ) : sel?.managed ? (
          <>
            <div className="mono mb-1 truncate text-xs text-muted-foreground">{sel.path}</div>
            <div className="mb-2 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
              <Badge variant="secondary" className="font-normal">
                read-only
              </Badge>
              <span>
                {sel.managed.source === 'claude.ai'
                  ? 'Synced from your claude.ai skills. The CLI replaces it on every sync, so change it there.'
                  : `Installed by the ${sel.managed.source} plugin${sel.managed.enabled ? '' : ' (turned off)'}. The CLI replaces it on every plugin update. To change it, copy it into a user skill.`}
              </span>
            </div>
            <pre className="mono max-h-[70vh] overflow-auto rounded-lg border border-border bg-card p-3 text-[13px] leading-relaxed whitespace-pre-wrap">
              {text}
            </pre>
          </>
        ) : sel ? (
          <>
            <div className="mono mb-1 truncate text-xs text-muted-foreground">{sel.path}</div>
            <MonoEditor value={text} onChange={setText} />
            <SaveBar
              status={status}
              dirty={text !== loaded}
              onSave={async () => {
                try {
                  await api.send('PUT', '/api/config/file', { path: sel.path, content: text });
                  setStatus('');
                  setLoaded(text);
                } catch (e: any) {
                  setStatus(String(e.message));
                  throw e;
                }
              }}
              onDelete={async () => {
                if (kind === 'skills') await api.send('DELETE', '/api/config/skills', { path: sel.path });
                else await api.send('DELETE', '/api/config/file', { path: sel.path });
                setSel(null);
                void load();
              }}
            />
          </>
        ) : (
          <div className="mt-8 text-center text-sm text-muted-foreground">
            {kind === 'skills' ? 'SKILL.md files with name + description frontmatter. New skills are picked up live by sessions.' : 'Subagent .md files with name/description/tools frontmatter.'}
          </div>
        )}
      </div>
    </div>
  );
}

/* ---------- Memory ---------- */

function MemoryTab() {
  const projects = useStore((s) => s.projects);
  const [projectId, setProjectId] = useState('');
  const [files, setFiles] = useState<{ file: string; name: string | null; description: string | null; type: string | null }[]>([]);
  const [sel, setSel] = useState<string | null>(null);
  const [text, setText] = useState('');
  /** G1: dirty baseline — the memory file as it was last read (or the new template). */
  const [loaded, setLoaded] = useState('');
  const [status, setStatus] = useState('');
  /** S6: naming a new memory file used to be a native `prompt()`. */
  const [naming, setNaming] = useState(false);

  useEffect(() => {
    if (!projectId && projects.length) setProjectId(projects[0].id);
  }, [projects]);

  const load = useCallback(async () => {
    if (projectId) setFiles(await api.get(`/api/config/memory/${projectId}`));
  }, [projectId]);
  useEffect(() => {
    void load();
  }, [load]);
  useConfigRefresh(load);

  return (
    <div className="flex min-h-full gap-4">
      <div className="w-80 shrink-0">
        <Select
          value={projectId}
          onValueChange={(v) => {
            setProjectId(v);
            setSel(null);
          }}
        >
          <SelectTrigger size="sm" className="w-full">
            <SelectValue placeholder="project" />
          </SelectTrigger>
          <SelectContent>
            {projects.map((p) => (
              <SelectItem key={p.id} value={p.id}>
                {p.path ?? p.id}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <div className="mt-2 space-y-1 overflow-y-auto">
          {files.map((f) => (
            <button
              key={f.file}
              onClick={async () => {
                setSel(f.file);
                setStatus('');
                const r = await api.get<{ content: string }>(`/api/config/memory/${projectId}/file?file=${encodeURIComponent(f.file)}`);
                setText(r.content);
                setLoaded(r.content);
              }}
              title={f.description ?? f.file}
              className={cn('block w-full rounded-md px-3 py-1.5 text-left', sel === f.file ? 'bg-accent' : 'hover:bg-accent/50')}
            >
              <div className="flex items-center gap-1.5 text-sm">
                <span className="truncate">{f.name ?? f.file}</span>
                {f.type && (
                  <Badge variant="secondary" className="shrink-0 border-transparent bg-accent px-1.5 py-0 text-[10px] text-accent-foreground">
                    {f.type}
                  </Badge>
                )}
              </div>
              <div className="truncate text-xs text-muted-foreground">{f.description}</div>
            </button>
          ))}
          {/* X3: the shared empty-state shape, at list-cell scale */}
          {files.length === 0 && <EmptyState compact icon={<Notebook size={20} />} title="no memory files here" />}
        </div>
        <Button size="sm" className="mt-2" onClick={() => setNaming(true)}>
          <Plus size={14} weight="bold" />
          New memory
        </Button>
        {/* S6 */}
        <TextPromptDialog
          open={naming}
          title="New memory file"
          description="Written to ~/.claude/projects/<id>/memory. The MEMORY.md index stays in sync automatically."
          label="File name"
          placeholder="kebab-case, no .md"
          confirmLabel="Create"
          onConfirm={(name) => {
            setSel(`${name}.md`);
            setText(`---\nname: ${name}\ndescription: \nmetadata:\n  type: project\n---\n\n`);
            setLoaded(''); // a file that does not exist yet is dirty from the first keystroke
          }}
          onOpenChange={setNaming}
        />
      </div>
      <div className="min-w-0 flex-1">
        {sel ? (
          <>
            <div className="mono mb-1 text-xs text-muted-foreground">{sel} — MEMORY.md index stays in sync automatically</div>
            <MonoEditor value={text} onChange={setText} />
            <SaveBar
              status={status}
              dirty={text !== loaded}
              onSave={async () => {
                try {
                  await api.send('PUT', `/api/config/memory/${projectId}/file`, { file: sel, content: text });
                  setStatus('');
                  setLoaded(text);
                  void load();
                } catch (e: any) {
                  setStatus(String(e.message));
                  throw e;
                }
              }}
              onDelete={async () => {
                await api.send('DELETE', `/api/config/memory/${projectId}/file`, { file: sel });
                setSel(null);
                void load();
              }}
            />
          </>
        ) : (
          <div className="mt-8 text-center text-sm text-muted-foreground">Per-project auto-memory files (~/.claude/projects/&lt;id&gt;/memory).</div>
        )}
      </div>
    </div>
  );
}

/* ---------- MCP ---------- */

function McpTab() {
  const [servers, setServers] = useState<{ name: string; spec: string; status: string }[]>([]);
  const [loading, setLoading] = useState(false);
  const [adding, setAdding] = useState(false);
  const [form, setForm] = useState({ name: '', transport: 'stdio', command: '', args: '', url: '', env: '' });
  const [status, setStatus] = useState('');
  /** S6: removing a server used to be a native `confirm()`. */
  const [removing, setRemoving] = useState<string | null>(null);
  const removingName = useRef('');
  if (removing) removingName.current = removing;

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const r = await api.get<{ servers: typeof servers }>('/api/config/mcp');
      setServers(r.servers);
    } finally {
      setLoading(false);
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);

  async function add() {
    setStatus('adding…');
    try {
      const env: Record<string, string> = {};
      for (const line of form.env.split('\n')) {
        const m = line.match(/^([A-Z0-9_]+)=(.*)$/);
        if (m) env[m[1]] = m[2];
      }
      await api.send('POST', '/api/config/mcp', {
        name: form.name,
        scope: 'user',
        transport: form.transport,
        command: form.command || undefined,
        args: form.args ? form.args.split(' ').filter(Boolean) : undefined,
        url: form.url || undefined,
        env: Object.keys(env).length ? env : undefined,
      });
      setStatus(`${OK}added`);
      setAdding(false);
      void load();
    } catch (e: any) {
      setStatus(String(e.message));
    }
  }

  return (
    <div className="max-w-3xl">
      <div className="mb-3 flex items-center gap-2">
        <Button size="sm" variant="secondary" onClick={() => void load()}>
          <ArrowsClockwise size={14} className={cn(loading && 'animate-spin')} />
          {loading ? 'checking…' : 'Refresh (runs claude mcp list)'}
        </Button>
        <Button size="sm" onClick={() => setAdding(!adding)}>
          <Plus size={14} weight="bold" />
          Add server
        </Button>
        <span className="text-sm text-destructive">{status.startsWith(OK) ? '' : status}</span>
      </div>

      {adding && (
        <div className="mb-3 space-y-2 rounded-lg border border-border p-3 text-sm">
          <div className="flex gap-2">
            <Input placeholder="name" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} className="flex-1 bg-secondary" />
            <Select value={form.transport} onValueChange={(v) => setForm({ ...form, transport: v })}>
              <SelectTrigger className="shrink-0">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="stdio">stdio</SelectItem>
                <SelectItem value="http">http</SelectItem>
                <SelectItem value="sse">sse</SelectItem>
              </SelectContent>
            </Select>
          </div>
          {form.transport === 'stdio' ? (
            <div className="flex gap-2">
              <Input placeholder="command (e.g. npx)" value={form.command} onChange={(e) => setForm({ ...form, command: e.target.value })} className="w-40 bg-secondary" />
              <Input placeholder="args (e.g. -y some-mcp)" value={form.args} onChange={(e) => setForm({ ...form, args: e.target.value })} className="flex-1 bg-secondary" />
            </div>
          ) : (
            <Input placeholder="url" value={form.url} onChange={(e) => setForm({ ...form, url: e.target.value })} className="bg-secondary" />
          )}
          <Textarea placeholder={'env vars, one per line:\nAPI_KEY=value'} value={form.env} onChange={(e) => setForm({ ...form, env: e.target.value })} rows={2} className="mono bg-secondary text-xs" />
          <Button size="sm" onClick={() => void add()}>
            Add (user scope)
          </Button>
        </div>
      )}

      <div className="space-y-2">
        {servers.map((s) => (
          <div key={s.name} className="flex items-center gap-3 rounded-lg border border-border px-3 py-1.5">
            <Circle
              weight="fill"
              className={cn('size-2 shrink-0', s.status.includes('Connected') ? 'text-primary' : 'text-destructive')}
            />
            <div className="min-w-0 flex-1">
              <div className="text-sm font-medium">{s.name}</div>
              <div className="mono truncate text-xs text-muted-foreground" title={s.spec}>
                {s.spec}
              </div>
            </div>
            <span className="text-xs text-muted-foreground">{s.status}</span>
            <Button size="xs" variant="ghost" className="hover:text-destructive" onClick={() => setRemoving(s.name)}>
              <Trash size={14} />
              remove
            </Button>
          </div>
        ))}
        {/* X3: the shared empty-state shape */}
        {servers.length === 0 && !loading && (
          <EmptyState compact icon={<Plugs size={20} />} title="no servers reported">
            Hit refresh to run <span className="mono">claude mcp list</span>.
          </EmptyState>
        )}
      </div>

      {/* S6 */}
      <ConfirmDialog
        open={removing !== null}
        // the name has to survive the close animation, so it is remembered outside state
        title={`Remove ${removingName.current}?`}
        description="The server is unregistered from the user scope via the claude mcp CLI. Sessions already running keep their current tools."
        confirmLabel="Remove"
        onConfirm={() => {
          const name = removing;
          if (!name) return;
          void api
            .send('DELETE', '/api/config/mcp', { name, scope: 'user' })
            .then(() => load())
            .catch((e: any) => setStatus(String(e.message)));
        }}
        onOpenChange={(o) => {
          if (!o) setRemoving(null);
        }}
      />
      <p className="mt-3 text-xs text-muted-foreground">
        User-scope servers are managed via the <span className="mono">claude mcp</span> CLI (never by editing ~/.claude.json directly). Project servers live in <span className="mono">.mcp.json</span>.
      </p>
    </div>
  );
}

/* ---------- shell ---------- */

const TABS = [
  { id: 'settings', label: 'Settings' },
  { id: 'claudemd', label: 'CLAUDE.md' },
  { id: 'skills', label: 'Skills' },
  { id: 'agents', label: 'Agents' },
  { id: 'memory', label: 'Memory' },
  { id: 'mcp', label: 'MCP' },
] as const;

/**
 * G3: the strip is the vendored Radix Tabs now — same look (underline, not the
 * default pill), but with roving focus and arrow-key navigation for free. The
 * panels stay mount-on-activate exactly as the old `tab === x &&` render did.
 */
export default function ConfigCenter() {
  const [tab, setTab] = useState<(typeof TABS)[number]['id']>('settings');
  return (
    <Tabs
      value={tab}
      onValueChange={(v) => setTab(v as (typeof TABS)[number]['id'])}
      className="flex h-full min-h-0 flex-col gap-0"
    >
      <TabsList className="w-full shrink-0 justify-start gap-1 overflow-x-auto rounded-none border-b border-border bg-transparent px-4 pt-3 pb-0">
        {TABS.map((t) => (
          <TabsTrigger
            key={t.id}
            value={t.id}
            className="flex-none rounded-t-md rounded-b-none border-b-2 border-transparent px-3 py-2 data-[state=active]:border-highlight data-[state=active]:bg-transparent data-[state=active]:text-foreground"
          >
            {t.label}
          </TabsTrigger>
        ))}
      </TabsList>
      <TabsContent value="settings" className="min-h-0 overflow-y-auto p-4">
        <SettingsTab />
      </TabsContent>
      <TabsContent value="claudemd" className="min-h-0 overflow-y-auto p-4">
        <ClaudeMdTab />
      </TabsContent>
      <TabsContent value="skills" className="min-h-0 overflow-y-auto p-4">
        <MdCollectionTab kind="skills" />
      </TabsContent>
      <TabsContent value="agents" className="min-h-0 overflow-y-auto p-4">
        <MdCollectionTab kind="agents" />
      </TabsContent>
      <TabsContent value="memory" className="min-h-0 overflow-y-auto p-4">
        <MemoryTab />
      </TabsContent>
      <TabsContent value="mcp" className="min-h-0 overflow-y-auto p-4">
        <McpTab />
      </TabsContent>
    </Tabs>
  );
}
