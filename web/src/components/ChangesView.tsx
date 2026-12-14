import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowClockwise,
  ArrowCounterClockwise,
  ArrowDown,
  ArrowLeft,
  ArrowSquareOut,
  ArrowUp,
  ChatCircleDots,
  CheckCircle,
  Code,
  GitBranch,
  GitDiff,
  WarningCircle,
} from '@phosphor-icons/react';
import { api, apiError } from '../api';
import { useStore } from '../store';
import DiffView, { DiffStat, diffTotals, firstChangedLine, parseUnifiedDiff } from './DiffView';
import CollapseCaret from './CollapseCaret';
import EmptyState from './EmptyState';
import { ConfirmDialog } from './ui-dialogs';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { BREAKPOINTS, useMediaQuery } from '@/lib/useMediaQuery';
import { cn } from '@/lib/utils';

/*
 * The review screen: every repo under a folder that has uncommitted changes,
 * each expandable to its changed files, and the selected file's diff beside it.
 * The folder may be a repo itself or — the common case here — a folder holding
 * many sibling repos; the server (`/api/git/repos`) works out which.
 *
 * Below md the two halves stack: the list fills the screen, choosing a file
 * replaces it with the diff, and a Back button returns.
 */

// ---- server contracts (server/src/git.ts) ----

interface RepoSummary {
  root: string;
  name: string;
  branch: string;
  changed: number;
  upstream?: string;
  ahead?: number;
  behind?: number;
  error?: string;
}

interface RepoList {
  dir: string;
  insideRepo: boolean;
  repos: RepoSummary[];
  scanned: number;
  hiddenClean: number;
  capped: boolean;
}

interface GitFileChange {
  path: string;
  status: string;
  staged: boolean;
  oldPath?: string;
}

interface FileDiffResponse {
  repo: string;
  path: string;
  staged: boolean;
  untracked: boolean;
  diff: string;
  binary: boolean;
  truncated: boolean;
}

type Load<T> = { state: 'loading' } | { state: 'error'; error: string } | { state: 'ready'; data: T };

interface Selection {
  repo: string;
  file: GitFileChange;
}

// ---- helpers ----

const STATUS_INFO: Record<string, { label: string; tone: string }> = {
  M: { label: 'Modified', tone: 'bg-highlight/15 text-highlight' },
  T: { label: 'Type changed', tone: 'bg-highlight/15 text-highlight' },
  A: { label: 'Added', tone: 'bg-primary/15 text-primary' },
  '?': { label: 'Untracked', tone: 'bg-primary/15 text-primary' },
  D: { label: 'Deleted', tone: 'bg-destructive/15 text-destructive' },
  R: { label: 'Renamed', tone: 'bg-accent text-accent-foreground' },
  C: { label: 'Copied', tone: 'bg-accent text-accent-foreground' },
  U: { label: 'Conflict', tone: 'bg-destructive/25 text-destructive' },
};

/** what the badge shows: git's letter, except untracked (N, new) and conflicts (!), so "U" is never ambiguous */
const STATUS_LETTER: Record<string, string> = { '?': 'N', U: '!' };

function StatusBadge({ status }: { status: string }) {
  const info = STATUS_INFO[status] ?? { label: status, tone: 'bg-muted text-muted-foreground' };
  return (
    <span
      title={info.label}
      aria-label={info.label}
      className={cn('mono inline-grid size-5 shrink-0 place-items-center rounded text-[11px] font-semibold', info.tone)}
    >
      {STATUS_LETTER[status] ?? status}
    </span>
  );
}

function StagedChip() {
  return (
    <span className="shrink-0 rounded border border-border px-1 text-[10px] leading-4 text-muted-foreground">staged</span>
  );
}

const fileKey = (repo: string, f: GitFileChange): string => `${repo}\0${f.path}\0${f.staged ? 1 : 0}`;

function splitPath(p: string): { base: string; dir: string } {
  const i = p.lastIndexOf('/');
  return i < 0 ? { base: p, dir: '' } : { base: p.slice(i + 1), dir: p.slice(0, i) };
}

function joinRepo(repo: string, rel: string): string {
  return repo.endsWith('/') ? repo + rel : `${repo}/${rel}`;
}

function tildify(p: string, home: string): string {
  return home && (p === home || p.startsWith(home + '/')) ? '~' + p.slice(home.length) : p;
}

/** A path as one shell word: bare when it is plain, single-quoted when it has spaces or shell characters. */
function shellQuote(p: string): string {
  return /^[\w@%+=:,./-]+$/.test(p) ? p : `'${p.replace(/'/g, `'\\''`)}'`;
}

/** Discarding a file git has never committed (untracked, or newly added) deletes it — there is no version to go back to. */
function discardDeletes(f: GitFileChange): boolean {
  return f.status === '?' || f.status === 'A';
}

/** The message "Ask Claude to review" sends. */
export function reviewPrompt(repo: RepoSummary, files: GitFileChange[]): string {
  const paths = [...new Set(files.map((f) => f.path))];
  const shown = paths.slice(0, 40);
  const more = paths.length - shown.length;
  const list = shown.join(', ') + (more > 0 ? `, and ${more} more` : '');
  const branch = repo.branch ? ` on ${repo.branch}` : '';
  const at = shellQuote(repo.root);
  return (
    `Review the uncommitted changes in ${repo.root}${branch} (files: ${list || 'none listed'}). ` +
    `Read them with \`git -C ${at} diff\` and \`git -C ${at} diff --cached\` ` +
    `(untracked files have no diff — read those directly), then point out bugs, risky changes and anything left unfinished.`
  );
}

function discardDescription(f: GitFileChange): string {
  if (f.status === '?') return `${f.path} is not tracked by git, so this deletes the file. This cannot be undone.`;
  if (f.status === 'A') return `${f.path} is new and has never been committed, so this deletes the file. This cannot be undone.`;
  const rename = f.oldPath ? `, and the rename from ${f.oldPath} is undone` : '';
  return `${f.path} goes back to its last committed version — staged and unstaged edits both${rename}. This cannot be undone.`;
}

// ---- skeletons ----

function ListSkeleton() {
  return (
    <div className="space-y-4 p-3" aria-busy="true">
      {[70, 55, 62].map((w, i) => (
        <div key={i} className="space-y-2">
          <Skeleton className="h-4" style={{ width: `${w}%` }} />
          <Skeleton className="h-3 w-1/3" />
        </div>
      ))}
      <span className="sr-only">Loading repositories</span>
    </div>
  );
}

function DiffSkeleton() {
  return (
    <div className="space-y-2 p-3" aria-busy="true">
      <Skeleton className="h-7 w-full" />
      {[82, 64, 90, 40, 72, 58, 86, 35, 66, 77].map((w, i) => (
        <Skeleton key={i} className="h-3.5" style={{ width: `${w}%` }} />
      ))}
      <span className="sr-only">Loading diff</span>
    </div>
  );
}

// ---- the view ----

export interface ChangesViewProps {
  /** the folder to review: a repo, a folder inside one, or a folder of repos */
  root: string;
  /** "Ask Claude to review" — the caller decides where the message goes */
  onAsk?: (text: string, repoRoot: string) => void;
  className?: string;
}

export default function ChangesView({ root, onAsk, className }: ChangesViewProps) {
  const home = useStore((s) => s.home);
  const isMdUp = useMediaQuery(BREAKPOINTS.md);

  const [list, setList] = useState<Load<RepoList>>({ state: 'loading' });
  const [files, setFiles] = useState<Record<string, Load<GitFileChange[]>>>({});
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [sel, setSel] = useState<Selection | null>(null);
  const [diff, setDiff] = useState<Load<FileDiffResponse> | null>(null);
  /** the file the discard dialog is asking about — fixed when it opens, so a refresh underneath cannot retarget it */
  const [pending, setPending] = useState<Selection | null>(null);
  const [discarding, setDiscarding] = useState(false);
  const [refreshing, setRefreshing] = useState(false);

  // stale-response guards: only the newest request of each kind may land
  const listSeq = useRef(0);
  const diffSeq = useRef(0);
  const fileSeq = useRef<Record<string, number>>({});
  const expandedRef = useRef(expanded);
  expandedRef.current = expanded;
  const selRef = useRef(sel);
  selRef.current = sel;

  const loadFiles = useCallback(async (repo: string): Promise<GitFileChange[] | null> => {
    const seq = (fileSeq.current[repo] ?? 0) + 1;
    fileSeq.current[repo] = seq;
    setFiles((m) => (m[repo]?.state === 'ready' ? m : { ...m, [repo]: { state: 'loading' } }));
    try {
      const data = await api.get<GitFileChange[]>(`/api/git/status?repo=${encodeURIComponent(repo)}`);
      if (fileSeq.current[repo] === seq) setFiles((m) => ({ ...m, [repo]: { state: 'ready', data } }));
      return data;
    } catch (e: unknown) {
      if (fileSeq.current[repo] === seq) setFiles((m) => ({ ...m, [repo]: { state: 'error', error: apiError(e) } }));
      return null;
    }
  }, []);

  const loadDiff = useCallback(async (s: Selection) => {
    const seq = ++diffSeq.current;
    setDiff({ state: 'loading' });
    try {
      const q = `repo=${encodeURIComponent(s.repo)}&path=${encodeURIComponent(s.file.path)}&staged=${s.file.staged ? 1 : 0}`;
      const data = await api.get<FileDiffResponse>(`/api/git/diff?${q}`);
      if (diffSeq.current === seq) setDiff({ state: 'ready', data });
    } catch (e: unknown) {
      if (diffSeq.current === seq) setDiff({ state: 'error', error: apiError(e) });
    }
  }, []);

  const select = useCallback(
    (s: Selection | null) => {
      setSel(s);
      if (s) void loadDiff(s);
      else {
        diffSeq.current++;
        setDiff(null);
      }
    },
    [loadDiff],
  );

  /** (Re)load everything: the repo list, the open repos' files, and the selected diff if it still exists. */
  const load = useCallback(
    async (opts: { initial?: boolean } = {}) => {
      const seq = ++listSeq.current;
      if (opts.initial) setList({ state: 'loading' });
      let data: RepoList;
      try {
        data = await api.get<RepoList>(`/api/git/repos?dir=${encodeURIComponent(root)}`);
      } catch (e: unknown) {
        if (listSeq.current === seq) setList({ state: 'error', error: apiError(e) });
        return;
      }
      if (listSeq.current !== seq) return;
      setList({ state: 'ready', data });

      const roots = new Set(data.repos.filter((r) => !r.error).map((r) => r.root));
      // a short list opens itself; otherwise keep what the user had open
      const open = opts.initial
        ? new Set(roots.size <= 3 ? roots : [])
        : new Set([...expandedRef.current].filter((r) => roots.has(r)));
      setExpanded(open);
      // the selected file's repo is re-read even if its row was collapsed, so the diff can stay
      const cur = selRef.current;
      const toLoad = new Set(open);
      if (cur && roots.has(cur.repo)) toLoad.add(cur.repo);
      const loaded = await Promise.all([...toLoad].map(async (r) => [r, await loadFiles(r)] as const));
      if (listSeq.current !== seq) return;

      // read the selection again: a click may have changed it while the files loaded
      const now = selRef.current;
      if (now) {
        const still = loaded.find(([r]) => r === now.repo)?.[1];
        if (still === undefined) {
          // its repo is gone from the list (now clean): drop it; otherwise it was picked mid-load — leave it be
          if (!roots.has(now.repo)) select(null);
          return;
        }
        const match = still?.find((f) => f.path === now.file.path && f.staged === now.file.staged);
        if (match) select({ repo: now.repo, file: match });
        else select(null);
      } else if (isMdUp) {
        // from md up there is room for both halves: show the first diff instead of an empty pane
        const first = loaded.find(([, fs]) => fs && fs.length > 0);
        if (first?.[1]) select({ repo: first[0], file: first[1][0] });
      }
    },
    [root, loadFiles, select, isMdUp],
  );

  useEffect(() => {
    setFiles({});
    setSel(null);
    setDiff(null);
    void load({ initial: true });
    // only a new root starts over; `load` itself is rebuilt on every render that matters
  }, [root]);

  async function refresh(): Promise<void> {
    setRefreshing(true);
    try {
      await load();
    } finally {
      setRefreshing(false);
    }
  }

  function toggleRepo(repo: string): void {
    const next = new Set(expanded);
    if (next.has(repo)) next.delete(repo);
    else {
      next.add(repo);
      if (files[repo]?.state !== 'ready') void loadFiles(repo);
    }
    setExpanded(next);
  }

  const repos = list.state === 'ready' ? list.data.repos : [];
  const selRepo = sel ? repos.find((r) => r.root === sel.repo) ?? null : null;
  const parsed = useMemo(
    () => (diff?.state === 'ready' && diff.data.diff ? parseUnifiedDiff(diff.data.diff) : []),
    [diff],
  );
  const totals = useMemo(() => diffTotals(parsed), [parsed]);

  const selAbs = sel ? joinRepo(sel.repo, sel.file.path) : null;
  const selDeleted = sel?.file.status === 'D';
  const selDeletes = !!sel && discardDeletes(sel.file);

  function openSelected(line?: number): void {
    if (!selAbs) return;
    void useStore.getState().openFile(selAbs, line ? { line } : undefined);
  }

  function ask(repo: RepoSummary): void {
    const fl = files[repo.root];
    onAsk?.(reviewPrompt(repo, fl?.state === 'ready' ? fl.data : []), repo.root);
  }

  async function discard(target: Selection): Promise<void> {
    setDiscarding(true);
    const { repo, file } = target;
    try {
      await api.send('POST', '/api/git/discard', { repo, path: file.path });
      useStore.getState().toast(discardDeletes(file) ? `Deleted ${file.path}` : `Discarded changes to ${file.path}`);
      if (selRef.current && fileKey(selRef.current.repo, selRef.current.file) === fileKey(repo, file)) select(null);
      await load();
    } catch (e: unknown) {
      useStore.getState().toast(apiError(e), 'error');
    } finally {
      setDiscarding(false);
    }
  }

  // ---- render ----

  const listBody = (() => {
    if (list.state === 'loading') return <ListSkeleton />;
    if (list.state === 'error') {
      return (
        <EmptyState compact icon={<WarningCircle size={20} />} title="Could not read the repositories">
          {list.error}
        </EmptyState>
      );
    }
    return (
      <div className="py-1">
        {list.data.repos.map((repo) => {
          const isOpen = expanded.has(repo.root);
          const fl = files[repo.root];
          return (
            <div key={repo.root} className="border-b border-border/60 last:border-b-0">
              <button
                type="button"
                onClick={() => !repo.error && toggleRepo(repo.root)}
                aria-expanded={isOpen}
                aria-disabled={!!repo.error}
                className="tap-row flex w-full items-start gap-2 px-3 py-2 text-left"
              >
                <CollapseCaret open={isOpen} className={cn('mt-1 text-muted-foreground/60', repo.error && 'invisible')} />
                <span className="min-w-0 flex-1">
                  <span className="flex items-center gap-2">
                    <span className="truncate text-[13px] font-semibold text-foreground">{repo.name}</span>
                    {!repo.error && (
                      <span className="ml-auto shrink-0 rounded-full bg-secondary px-1.5 text-[11px] tabular-nums text-secondary-foreground">
                        {repo.changed}
                      </span>
                    )}
                  </span>
                  {repo.error ? (
                    <span className="mt-0.5 flex items-start gap-1 text-[11px] text-destructive">
                      <WarningCircle size={12} className="mt-px shrink-0" />
                      <span className="line-clamp-2">{repo.error}</span>
                    </span>
                  ) : (
                    <span className="mt-0.5 flex min-w-0 items-center gap-1 text-[11px] text-muted-foreground">
                      <GitBranch size={12} className="shrink-0" />
                      <span className="mono truncate">{repo.branch}</span>
                      {!!repo.ahead && (
                        <span className="flex shrink-0 items-center" title={`${repo.ahead} commits ahead of ${repo.upstream}`}>
                          <ArrowUp size={10} />
                          {repo.ahead}
                        </span>
                      )}
                      {!!repo.behind && (
                        <span className="flex shrink-0 items-center" title={`${repo.behind} commits behind ${repo.upstream}`}>
                          <ArrowDown size={10} />
                          {repo.behind}
                        </span>
                      )}
                    </span>
                  )}
                </span>
              </button>
              {isOpen && (
                <div className="pb-2">
                  {!fl || fl.state === 'loading' ? (
                    <div className="space-y-1.5 py-1 pr-3 pl-9">
                      <Skeleton className="h-3.5 w-3/4" />
                      <Skeleton className="h-3.5 w-1/2" />
                    </div>
                  ) : fl.state === 'error' ? (
                    <div className="py-1 pr-3 pl-9 text-[12px] text-destructive">{fl.error}</div>
                  ) : fl.data.length === 0 ? (
                    <div className="py-1 pr-3 pl-9 text-[12px] text-muted-foreground">No changes any more.</div>
                  ) : (
                    <ul>
                      {fl.data.map((f) => {
                        const { base, dir } = splitPath(f.path);
                        const active = sel !== null && fileKey(sel.repo, sel.file) === fileKey(repo.root, f);
                        return (
                          <li key={fileKey(repo.root, f)}>
                            <button
                              type="button"
                              onClick={() => select({ repo: repo.root, file: f })}
                              aria-current={active || undefined}
                              title={f.oldPath ? `${f.oldPath} → ${f.path}` : f.path}
                              className={cn(
                                'tap-row flex w-full items-center gap-2 py-1 pr-3 pl-8 text-left text-[12.5px]',
                                active && 'bg-accent text-accent-foreground',
                              )}
                            >
                              <StatusBadge status={f.status} />
                              <span className="min-w-0 flex-1 truncate">
                                <span className="text-foreground">{base}</span>
                                {dir && <span className="ml-1.5 text-[11px] text-muted-foreground">{dir}</span>}
                              </span>
                              {f.staged && <StagedChip />}
                            </button>
                          </li>
                        );
                      })}
                    </ul>
                  )}
                  {onAsk && fl?.state === 'ready' && fl.data.length > 0 && (
                    <div className="pt-1 pr-3 pl-8">
                      <Button variant="ghost" size="xs" onClick={() => ask(repo)}>
                        <ChatCircleDots />
                        Ask Claude to review
                      </Button>
                    </div>
                  )}
                </div>
              )}
            </div>
          );
        })}
        {(list.data.hiddenClean > 0 || list.data.capped) && (
          <p className="px-3 pt-2 pb-3 text-[11px] text-muted-foreground">
            {list.data.hiddenClean > 0 &&
              `${list.data.hiddenClean} clean ${list.data.hiddenClean === 1 ? 'repository' : 'repositories'} not shown.`}
            {list.data.capped && ' The folder is large; the scan stopped early.'}
          </p>
        )}
      </div>
    );
  })();

  const diffBody = (() => {
    if (!sel) {
      return (
        <EmptyState icon={<GitDiff size={32} />} title="Pick a file" className="m-auto">
          Choose a changed file to see its diff.
        </EmptyState>
      );
    }
    if (!diff || diff.state === 'loading') return <DiffSkeleton />;
    if (diff.state === 'error') {
      return (
        <EmptyState icon={<WarningCircle size={32} />} title="Could not load the diff" className="m-auto">
          {diff.error}
        </EmptyState>
      );
    }
    const d = diff.data;
    if (d.binary) {
      return (
        <EmptyState title="Binary file" className="m-auto">
          There is no text diff to show for this file.
        </EmptyState>
      );
    }
    if (!d.diff) {
      return (
        <EmptyState title={d.truncated ? 'Too large to show' : 'No text changes'} className="m-auto">
          {d.truncated ? 'This file is too large to diff here — open it instead.' : 'Only the file mode or metadata changed.'}
        </EmptyState>
      );
    }
    return (
      <div className="space-y-2 p-3">
        {d.truncated && (
          <div className="rounded-md border border-border bg-secondary/50 px-3 py-1.5 text-[12px] text-muted-foreground">
            This diff is longer than 1 MB; only the first part is shown.
          </div>
        )}
        <DiffView
          diff={parsed}
          showFileHeader={parsed.length > 1}
          onOpenLine={selDeleted ? undefined : (line) => openSelected(line)}
        />
      </div>
    );
  })();

  const nothing = list.state === 'ready' && list.data.repos.length === 0 ? list.data : null;
  const rootLabel = tildify(list.state === 'ready' ? list.data.dir : root, home);

  return (
    <div className={cn('flex h-full min-h-0 flex-col bg-background', className)}>
      {/* toolbar */}
      <div className="flex min-w-0 items-center gap-2 border-b border-border px-3 py-2">
        <GitDiff size={18} className="shrink-0 text-muted-foreground" aria-hidden />
        <h2 className="serif shrink-0 text-lg leading-none">Changes</h2>
        <span className="mono min-w-0 truncate text-[12px] text-muted-foreground" title={rootLabel}>
          {rootLabel}
        </span>
        <Button
          variant="ghost"
          size="xs"
          className="ml-auto"
          onClick={() => void refresh()}
          disabled={refreshing || list.state === 'loading'}
        >
          <ArrowClockwise className={cn(refreshing && 'animate-spin')} />
          Refresh
        </Button>
      </div>

      {nothing ? (
        <div className="flex min-h-0 flex-1 overflow-y-auto">
          <EmptyState icon={<CheckCircle size={32} />} title="Nothing to review" className="m-auto">
            {nothing.insideRepo
              ? 'This repository has no uncommitted changes.'
              : nothing.scanned === 0
                ? `No git repositories in ${rootLabel}.`
                : `None of the ${nothing.scanned} ${nothing.scanned === 1 ? 'repository' : 'repositories'} in ${rootLabel} has uncommitted changes.`}
          </EmptyState>
        </div>
      ) : (
        <div className="flex min-h-0 flex-1">
          {/* repos + files */}
          <aside
            className={cn(
              'min-h-0 w-full shrink-0 overflow-y-auto md:w-80 md:border-r md:border-border lg:w-96',
              sel ? 'hidden md:block' : 'block',
            )}
          >
            {listBody}
          </aside>

          {/* the selected file's diff */}
          <section className={cn('min-h-0 min-w-0 flex-1 flex-col', sel ? 'flex' : 'hidden md:flex')}>
            {sel && (
              <div className="flex flex-wrap items-center gap-x-2 gap-y-1.5 border-b border-border px-3 py-2">
                <div className="flex min-w-0 flex-1 basis-56 items-center gap-2">
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    className="-ml-1 md:hidden"
                    onClick={() => select(null)}
                    aria-label="Back to the file list"
                    title="Back to the file list"
                  >
                    <ArrowLeft />
                  </Button>
                  <StatusBadge status={sel.file.status} />
                  <div className="min-w-0">
                    <div className="mono truncate text-[12.5px] text-foreground" title={sel.file.path}>
                      {sel.file.path}
                    </div>
                    <div className="flex min-w-0 items-center gap-1.5 text-[11px] text-muted-foreground">
                      <span className="truncate">
                        {selRepo?.name ?? sel.repo}
                        {sel.file.oldPath ? ` · from ${sel.file.oldPath}` : ''}
                      </span>
                      {sel.file.staged && <StagedChip />}
                      {diff?.state === 'ready' && parsed.length > 0 && <DiffStat added={totals.added} removed={totals.removed} />}
                    </div>
                  </div>
                </div>
                <div className="flex shrink-0 flex-wrap items-center gap-1">
                  <Button
                    variant="outline"
                    size="xs"
                    onClick={() => openSelected(firstChangedLine(parsed) ?? undefined)}
                    disabled={selDeleted}
                    title={selDeleted ? 'The file is deleted' : 'Open the file at its first change'}
                  >
                    <ArrowSquareOut />
                    Open file
                  </Button>
                  {useStore.getState().vscode.available && (
                    <Button
                      variant="outline"
                      size="xs"
                      onClick={() => selAbs && void useStore.getState().openInVSCode(selAbs, firstChangedLine(parsed) ?? undefined)}
                      disabled={selDeleted}
                      title="Open in VS Code at the first change"
                    >
                      <Code />
                      VS Code
                    </Button>
                  )}
                  <Button
                    variant="outline"
                    size="xs"
                    className="text-destructive hover:text-destructive"
                    onClick={() => setPending(sel)}
                    disabled={discarding}
                  >
                    <ArrowCounterClockwise />
                    {selDeletes ? 'Delete file' : 'Discard changes'}
                  </Button>
                  {onAsk && selRepo && (
                    <Button variant="outline" size="xs" onClick={() => ask(selRepo)}>
                      <ChatCircleDots />
                      Ask Claude to review
                    </Button>
                  )}
                </div>
              </div>
            )}
            <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">{diffBody}</div>
          </section>
        </div>
      )}

      <ConfirmDialog
        open={pending !== null}
        onOpenChange={(open) => !open && setPending(null)}
        title={
          pending
            ? `${discardDeletes(pending.file) ? 'Delete' : 'Discard changes to'} ${splitPath(pending.file.path).base}?`
            : 'Discard changes?'
        }
        description={pending ? discardDescription(pending.file) : undefined}
        confirmLabel={pending && discardDeletes(pending.file) ? 'Delete file' : 'Discard changes'}
        onConfirm={() => {
          if (pending) void discard(pending);
        }}
      />
    </div>
  );
}
