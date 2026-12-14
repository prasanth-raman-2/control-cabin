import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import { Brain, CircleNotch, FileText, FloppyDisk, Plus, Trash } from '@phosphor-icons/react';
import { api, apiError } from '../api';
import { useStore, type SetupTab } from '../store';
import SetupPanel from './SetupPanel';
import type { CodeEditorHandle } from './CodeEditor';
import { ConfirmDialog, TextPromptDialog } from './ui-dialogs';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Skeleton } from '@/components/ui/skeleton';
import { cn } from '@/lib/utils';

const CodeEditor = lazy(() => import('./CodeEditor'));

const SETUP_TABS: [SetupTab, string][] = [
  ['memory', 'Memory'],
  ['skills', 'Skills'],
  ['agents', 'Agents'],
  ['commands', 'Slash commands'],
  ['mcp', 'MCP servers'],
  ['loaded', 'What Claude loaded'],
];

/** What Claude reads about a folder: CLAUDE.md instruction files and auto-memory notes. */
type Entry =
  | { kind: 'claudemd'; key: string; label: string; sub: string; path: string; exists: boolean; /** the folder whose listing holds it */ from: string }
  | { kind: 'memory'; key: string; label: string; sub: string; projectId: string; file: string };

/** ~/.claude/projects/<id>: the folder path with every non-alphanumeric as `-` (as the CLI names it). */
function projectIdOf(dir: string): string {
  return dir.replace(/[^a-zA-Z0-9]/g, '-');
}

const LABELS: Record<string, string> = {
  user: 'Your instructions (every project)',
  project: 'CLAUDE.md',
  'project-dot': '.claude/CLAUDE.md',
  local: 'CLAUDE.local.md (not committed)',
};

/**
 * Claude's memory for one folder, editable in place: the CLAUDE.md files Claude Code
 * loads for it (yours, the folder's own and every parent's up to home) and the
 * auto-memory notes it keeps for the folder (~/.claude/projects/<id>/memory).
 * Opened from a workspace or a chat; `memoryDir` in the store says which folder.
 */
export default function MemoryDialog() {
  const dir = useStore((s) => s.memoryDir);
  const tab = useStore((s) => s.setupTab);
  const setTab = (t: SetupTab) => useStore.setState({ setupTab: t });
  const openMemory = useStore((s) => s.openMemory);
  const home = useStore((s) => s.home);
  const toast = useStore((s) => s.toast);

  const [entries, setEntries] = useState<Entry[] | null>(null);
  const [sel, setSel] = useState<Entry | null>(null);
  const [text, setText] = useState('');
  const [baseline, setBaseline] = useState('');
  const [busy, setBusy] = useState<'load' | 'save' | null>(null);
  const [naming, setNaming] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [leaving, setLeaving] = useState<(() => void) | null>(null);
  const dirty = !!sel && text !== baseline;
  const editorRef = useRef<CodeEditorHandle>(null);
  /** only the newest listing / file read may land */
  const loadSeq = useRef(0);
  const openSeq = useRef(0);
  const short = (p: string) => (home && p.startsWith(home) ? '~' + p.slice(home.length) : p);

  async function load(keepKey?: string) {
    if (!dir) return;
    const seq = ++loadSeq.current;
    type Listed = { id: string; path: string; exists: boolean };
    const list = (d: string) => api.get<Listed[]>(`/api/config/claudemd?dir=${encodeURIComponent(d)}`);
    // the folder and each parent up to (not including) home — Claude Code loads them all
    const dirs: string[] = [];
    for (let d = dir; d && d !== '/' && d !== home && dirs.length < 8; d = d.slice(0, d.lastIndexOf('/')) || '/') dirs.push(d);
    if (!dirs.length) dirs.push(dir);
    const out: Entry[] = [];
    const seen = new Set<string>();
    const failures: string[] = [];
    // one folder failing (the server refuses anything outside home) must not hide the rest
    const lists = await Promise.all(
      dirs.map((d) =>
        list(d).catch((e: unknown) => {
          failures.push(apiError(e));
          return null;
        }),
      ),
    );
    // home's listing is asked only for your own rules (~/.claude/rules)
    const homeList = home && !dirs.includes(home) ? await list(home).catch(() => null) : null;
    const add = (f: Listed, from: string, label: string, sub: string) => {
      if (seen.has(f.path)) return;
      seen.add(f.path);
      out.push({ kind: 'claudemd', key: f.path, label: f.exists ? label : `${label} (create)`, sub, path: f.path, exists: f.exists, from });
    };
    const parentOf = (p: string) => short(p.slice(0, p.lastIndexOf('/')) || '/');
    lists.forEach((files, i) => {
      for (const f of files ?? []) {
        // the folder's own CLAUDE.md is offered even before it exists; parents' only if they do
        if (!f.exists && !(i === 0 && f.id === 'project') && f.id !== 'user') continue;
        const label = f.id.startsWith('rule:') ? `rule: ${f.id.slice(5)}` : (LABELS[f.id] ?? f.id);
        add(f, dirs[i], label, f.id === 'user' ? short(f.path) : parentOf(f.path));
      }
    });
    // every folder refused: your own instructions are still worth showing (an empty `dir` lists just those)
    if (lists.every((l) => l === null)) {
      for (const f of (await list('').catch(() => null)) ?? []) {
        if (f.id === 'user') add(f, '', LABELS.user, short(f.path));
      }
    }
    for (const f of homeList ?? []) {
      if (home && f.exists && f.id.startsWith('rule:')) add(f, home, `your rule: ${f.id.slice(5)}`, parentOf(f.path));
    }
    const projectId = projectIdOf(dir);
    const mem = await api
      .get<{ file: string; name: string | null; description: string | null; type: string | null }[]>(`/api/config/memory/${projectId}`)
      .catch(() => []);
    if (seq !== loadSeq.current) return;
    for (const m of mem)
      out.push({
        kind: 'memory',
        key: `mem:${m.file}`,
        label: m.name ?? m.file.replace(/\.md$/, ''),
        sub: [m.type, m.description].filter(Boolean).join(' · '),
        projectId,
        file: m.file,
      });
    // said once per opening, not again after every save
    if (failures.length && keepKey === undefined) {
      toast(
        failures.length === dirs.length
          ? `Couldn’t load the instruction files: ${failures[0]}`
          : `Some folders’ instruction files couldn’t be listed: ${failures[0]}`,
        'error',
      );
    }
    setEntries(out);
    const keep = out.find((e) => e.key === keepKey);
    if (keep) setSel(keep);
  }

  useEffect(() => {
    setEntries(null);
    setSel(null);
    setText('');
    setBaseline('');
    setBusy(null);
    openSeq.current++;
    loadSeq.current++;
    if (dir) void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dir]);

  function clearSelection() {
    openSeq.current++;
    setSel(null);
    setText('');
    setBaseline('');
  }

  async function open(e: Entry) {
    const seq = ++openSeq.current;
    setSel(e);
    // never show (or let Save write) the previous file's text under this one
    setText('');
    setBaseline('');
    setBusy('load');
    try {
      let content = '';
      if (e.kind === 'claudemd') {
        if (e.exists) {
          // ask the folder that listed it: a rule under <folder>/.claude/rules is in no other listing
          const files = await api.get<{ path: string; content: string | null }[]>(
            `/api/config/claudemd?dir=${encodeURIComponent(e.from)}`,
          );
          const found = files.find((f) => f.path === e.path)?.content;
          // a missing file is an error — an empty editor here would let Save wipe the real one
          if (typeof found !== 'string') throw new Error(`${e.label} could not be read — it may have been moved or deleted`);
          content = found;
        }
      } else {
        content = (await api.get<{ content: string }>(`/api/config/memory/${e.projectId}/file?file=${encodeURIComponent(e.file)}`)).content;
        if (typeof content !== 'string') throw new Error(`${e.label} could not be read`);
      }
      if (seq !== openSeq.current) return;
      setText(content);
      setBaseline(content);
    } catch (err) {
      if (seq !== openSeq.current) return;
      toast(`Couldn’t open: ${apiError(err)}`, 'error');
      setSel(null);
    } finally {
      if (seq === openSeq.current) setBusy(null);
    }
  }

  /** Switching files (or closing) with unsaved edits asks first. */
  function guard(next: () => void) {
    if (dirty) setLeaving(() => next);
    else next();
  }

  /** The Save button and Mod-s share this: only real edits, one save at a time, never mid-load. */
  async function save() {
    if (!sel || !dirty || busy) return;
    setBusy('save');
    try {
      if (sel.kind === 'claudemd') await api.send('PUT', '/api/config/file', { path: sel.path, content: text });
      else await api.send('PUT', `/api/config/memory/${sel.projectId}/file`, { file: sel.file, content: text });
      setBaseline(text);
      toast('Saved — Claude reads it from the next message');
      await load(sel.key);
    } catch (e) {
      toast(`Couldn’t save: ${apiError(e)}`, 'error');
    } finally {
      setBusy(null);
    }
  }

  async function remove() {
    if (!sel) return;
    try {
      if (sel.kind === 'claudemd') await api.send('DELETE', '/api/config/file', { path: sel.path });
      else await api.send('DELETE', `/api/config/memory/${sel.projectId}/file`, { file: sel.file });
      clearSelection();
      await load();
    } catch (e) {
      toast(`Couldn’t delete: ${apiError(e)}`, 'error');
    }
  }

  function newMemory(name: string) {
    if (!dir) return;
    const slug = name.trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'note';
    // saving under a taken name would silently replace that memory
    const taken = entries?.find((e) => e.kind === 'memory' && e.file.toLowerCase() === `${slug}.md`);
    if (taken) {
      toast(`A memory named “${slug}” already exists — open it to edit it, or pick another name`, 'error');
      return;
    }
    openSeq.current++; // a file still loading must not land over the new note
    setBusy(null);
    const entry: Entry = { kind: 'memory', key: `mem:${slug}.md`, label: slug, sub: 'new', projectId: projectIdOf(dir), file: `${slug}.md` };
    setSel(entry);
    setBaseline('');
    setText(`---\nname: ${slug}\ndescription: \nmetadata:\n  type: project\n---\n\n`);
  }

  const groups: { title: string; items: Entry[] }[] = entries
    ? [
        { title: 'Instructions', items: entries.filter((e) => e.kind === 'claudemd') },
        { title: 'Auto memory', items: entries.filter((e) => e.kind === 'memory') },
      ]
    : [];

  return (
    <Dialog open={!!dir} onOpenChange={(o) => !o && guard(() => openMemory(null))}>
      <DialogContent
        className="flex h-[min(88vh,760px)] w-[min(1100px,96vw)] max-w-none flex-col gap-3 p-4 sm:max-w-none"
        onEscapeKeyDown={(ev) => {
          // Escape in the editor with its find panel open closes the panel, not the dialog
          const target = ev.target;
          if (target instanceof Element && target.closest('.cm-editor') && editorRef.current?.closeSearch()) ev.preventDefault();
        }}
      >
        <DialogHeader>
          <DialogTitle className="serif flex items-center gap-2">
            <Brain size={18} />
            Claude setup
          </DialogTitle>
          <DialogDescription className="mono truncate text-xs">{dir ? short(dir) : ''}</DialogDescription>
        </DialogHeader>
        {/* one place for everything Claude Code reads in this folder */}
        <div className="-mt-1 flex flex-wrap gap-1" role="tablist" aria-label="Claude setup sections">
          {SETUP_TABS.map(([id, label]) => (
            <button
              key={id}
              type="button"
              role="tab"
              aria-selected={tab === id}
              onClick={() => guard(() => setTab(id))}
              className={cn(
                'rounded-md border px-2.5 py-1 text-[12.5px] leading-none touch:py-2',
                tab === id ? 'border-primary/50 bg-primary/15 font-semibold' : 'border-border text-muted-foreground hover:bg-accent',
              )}
            >
              {label}
            </button>
          ))}
        </div>
        {tab !== 'memory' && dir ? (
          <SetupPanel kind={tab} dir={dir} />
        ) : (
        <div className="flex min-h-0 flex-1 flex-col gap-3 md:flex-row">
          <div className={cn('min-h-0 shrink-0 overflow-y-auto md:w-72', sel && 'hidden md:block')}>
            {!entries ? (
              <div className="space-y-2 p-1">
                <Skeleton className="h-8 w-full" />
                <Skeleton className="h-8 w-full" />
                <Skeleton className="h-8 w-3/4" />
              </div>
            ) : (
              groups.map((g) => (
                <div key={g.title} className="mb-3">
                  <div className="mb-1 flex items-center px-1 text-[11px] font-semibold tracking-wide text-muted-foreground uppercase">
                    <span className="flex-1">{g.title}</span>
                    {g.title === 'Auto memory' && (
                      <Button variant="ghost" size="xs" onClick={() => guard(() => setNaming(true))}>
                        <Plus size={12} weight="bold" />
                        New
                      </Button>
                    )}
                  </div>
                  {g.items.length === 0 && <div className="px-1 text-xs text-muted-foreground">nothing yet</div>}
                  {g.items.map((e) => (
                    <button
                      key={e.key}
                      type="button"
                      onClick={() => guard(() => void open(e))}
                      className={cn(
                        'mb-0.5 flex w-full items-start gap-2 rounded-md px-2 py-1.5 text-left hover:bg-accent',
                        sel?.key === e.key && 'bg-accent text-accent-foreground',
                      )}
                    >
                      <FileText size={14} className="mt-0.5 shrink-0 text-muted-foreground" />
                      <span className="min-w-0">
                        <span className="block truncate text-[13px]">{e.label}</span>
                        {e.sub && <span className="block truncate text-[11px] text-muted-foreground">{e.sub}</span>}
                      </span>
                    </button>
                  ))}
                </div>
              ))
            )}
          </div>
          <div className={cn('flex min-h-0 min-w-0 flex-1 flex-col rounded-lg border border-border', !sel && 'hidden md:flex')}>
            {!sel ? (
              <div className="m-auto max-w-sm p-6 text-center text-sm text-muted-foreground">
                Pick a file to read or edit. Instructions are loaded at the start of every chat in this folder; auto
                memory is what Claude saved for itself and recalls when relevant.
              </div>
            ) : (
              <>
                <div className="flex items-center gap-1.5 border-b border-border px-2 py-1.5">
                  <Button variant="ghost" size="xs" className="md:hidden" onClick={() => guard(clearSelection)}>
                    Back
                  </Button>
                  <span className="min-w-0 flex-1 truncate text-[13px]">
                    {sel.label}
                    {dirty && <span className="ml-2 text-[11px] text-highlight">unsaved</span>}
                  </span>
                  {(sel.kind === 'memory' || sel.exists) && (
                    <Button variant="ghost" size="xs" onClick={() => setDeleting(true)}>
                      <Trash size={13} />
                      Delete
                    </Button>
                  )}
                  <Button size="xs" onClick={() => void save()} disabled={!dirty || busy !== null}>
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
                      <CodeEditor
                        ref={editorRef}
                        value={text}
                        onChange={setText}
                        path={sel.kind === 'memory' ? sel.file : sel.path}
                        readOnly={false}
                        wrap
                        onSave={() => void save()}
                        className="h-full"
                      />
                    </Suspense>
                  )}
                </div>
              </>
            )}
          </div>
        </div>
        )}
        <TextPromptDialog
          open={naming}
          title="New memory"
          description="A note Claude keeps for this folder. Give it a short name."
          label="Name"
          placeholder="deploy-steps"
          confirmLabel="Create"
          onOpenChange={setNaming}
          onConfirm={(v) => {
            setNaming(false);
            newMemory(v);
          }}
        />
        <ConfirmDialog
          open={deleting}
          title={`Delete “${sel?.label ?? ''}”?`}
          description="The file is removed from disk. Claude stops reading it from the next message."
          confirmLabel="Delete"
          destructive
          onOpenChange={setDeleting}
          onConfirm={() => {
            setDeleting(false);
            void remove();
          }}
        />
        <ConfirmDialog
          open={!!leaving}
          title="Discard unsaved edits?"
          description="Your changes to this file have not been saved."
          confirmLabel="Discard"
          destructive
          onOpenChange={(o) => !o && setLeaving(null)}
          onConfirm={() => {
            const next = leaving;
            setLeaving(null);
            setText(baseline);
            next?.();
          }}
        />
      </DialogContent>
    </Dialog>
  );
}
