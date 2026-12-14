import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import { ArrowUDownLeft, ArrowsClockwise, Check, Circle, CircleNotch, Code, Copy, DownloadSimple, File as FileIcon, FloppyDisk, Folder, FolderOpen, MagnifyingGlass, PencilSimple, Warning, X } from '@phosphor-icons/react';
import { useStore } from '../store';
import type { OpenFile } from '../types';
import type { CodeEditorHandle } from './CodeEditor';
import { Markdown } from './Message';
import { ConfirmDialog } from './ui-dialogs';
import { Alert } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Skeleton } from '@/components/ui/skeleton';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { BREAKPOINTS, useMediaQuery } from '@/lib/useMediaQuery';
import { useSaveState } from '@/lib/useSaveState';
import { cn } from '@/lib/utils';

const WIDTH_KEY = 'cc.panel.width';
const DEFAULT_WIDTH = 420;
const MIN_WIDTH = 320;
const MAX_WIDTH = 800;
const WRAP_KEY = 'cc.editor.wrap';

/** CodeMirror is its own chunk — never in the main bundle; warmed when the panel opens. */
const loadCodeEditor = () => import('./CodeEditor');
const CodeEditor = lazy(loadCodeEditor);

/** Kinds with a rendered view; their source shows on "raw" or while editing. */
const RENDERED_KINDS = new Set(['markdown', 'html', 'csv']);
/** Kinds with no text for the code view. */
const NON_TEXT_KINDS = new Set(['dir', 'image', 'pdf', 'audio', 'video', 'binary']);
/** "Open at line N" requests that already flipped a rendered file to its source. */
const rawForGoto = new Set<number>();

/** Lines wrap unless the user turned it off — the old plain-text view always wrapped. */
function readWrap(): boolean {
  try {
    return localStorage.getItem(WRAP_KEY) !== '0';
  } catch {
    return true;
  }
}

function clampWidth(w: number): number {
  return Math.min(MAX_WIDTH, Math.max(MIN_WIDTH, Math.round(w)));
}

function readWidth(): number {
  try {
    const stored = Number(localStorage.getItem(WIDTH_KEY));
    return Number.isFinite(stored) && stored > 0 ? clampWidth(stored) : DEFAULT_WIDTH;
  } catch {
    return DEFAULT_WIDTH;
  }
}

function baseName(p: string): string {
  return p.split('/').filter(Boolean).pop() ?? p;
}

function fmtSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function SkeletonLines() {
  return (
    <div className="space-y-2">
      {Array.from({ length: 9 }, (_, i) => (
        <Skeleton key={i} className="h-3.5" style={{ width: `${96 - (i % 4) * 16}%` }} />
      ))}
    </div>
  );
}

export default function FilePanel() {
  const { openFiles, activeFilePath, setActiveFile, closeFile, setFileDraft, saveFile, refreshFile, setPanelOpen, wsUp } =
    useStore();
  const [width, setWidth] = useState<number>(readWidth);
  const [dragging, setDragging] = useState(false);
  const [editing, setEditing] = useState(false);
  const vscodeOn = useStore((s) => s.vscode.enabled && s.vscode.available);
  const [raw, setRaw] = useState(false);
  const [copied, setCopied] = useState(false);
  const [wrap, setWrap] = useState<boolean>(readWrap);
  /** mirrors CodeMirror's find panel, so the toolbar button can show it is open */
  const [searchOpen, setSearchOpen] = useState(false);
  const editorRef = useRef<CodeEditorHandle>(null);
  /** F1: a close that would drop unsaved edits waits here for a confirmation. */
  const [pendingClose, setPendingClose] = useState<{ kind: 'tab'; path: string } | { kind: 'panel' } | null>(null);
  /** F4: the tab strip scrolls — the fades only appear on the side that has more tabs. */
  const tabsRef = useRef<HTMLDivElement>(null);
  const [tabFade, setTabFade] = useState({ left: false, right: false });
  const save = useSaveState();
  /** "Reload from disk" on a tab with edits asks first — the path it is asking about */
  const [pendingReload, setPendingReload] = useState<string | null>(null);
  /** §14a: under lg there is no room to split the row — the panel becomes a drawer. */
  const drawer = !useMediaQuery(BREAKPOINTS.lg);

  const found = openFiles.find((f) => f.path === activeFilePath) ?? openFiles[0];
  const dirtyFiles = openFiles.filter((f) => f.dirty);

  const syncTabFade = useCallback(() => {
    const el = tabsRef.current;
    if (!el) return;
    const next = { left: el.scrollLeft > 2, right: el.scrollLeft + el.clientWidth < el.scrollWidth - 2 };
    setTabFade((f) => (f.left === next.left && f.right === next.right ? f : next));
  }, []);

  useLayoutEffect(syncTabFade, [syncTabFade, openFiles.length, width, activeFilePath]);

  useEffect(() => {
    try {
      localStorage.setItem(WIDTH_KEY, String(width));
    } catch {}
  }, [width]);

  useEffect(() => {
    try {
      localStorage.setItem(WRAP_KEY, wrap ? '1' : '0');
    } catch {}
  }, [wrap]);

  // fetch the editor chunk while the file itself loads
  useEffect(() => {
    loadCodeEditor().catch(() => {});
  }, []);

  // a new tab starts in read mode
  useEffect(() => {
    setEditing(false);
    setRaw(false);
    setCopied(false);
  }, [activeFilePath]);

  // "open at line N" on a markdown/html/csv file means its source — a rendered
  // page has no line N. Once per request, and after the reset above.
  const gotoNonce = found?.gotoLine?.nonce;
  const foundKind = found?.kind;
  useEffect(() => {
    if (gotoNonce === undefined || rawForGoto.has(gotoNonce)) return;
    if (!foundKind || !RENDERED_KINDS.has(foundKind)) return;
    rawForGoto.add(gotoNonce);
    setRaw(true);
  }, [gotoNonce, foundKind, activeFilePath]);

  // the panel is only mounted with at least one tab, but the array can race a close
  if (!found) return null;
  const file: OpenFile = found;

  const rawUrl = `/api/file/raw?path=${encodeURIComponent(file.path)}`;
  // path-shaped, so relative links inside a rendered page still resolve
  const previewUrl = `/api/preview${file.path.split('/').map(encodeURIComponent).join('/')}`;
  const editable = file.kind !== 'image' && file.kind !== 'binary' && !file.truncated && file.content !== null;
  const live = wsUp && !file.loading && !file.error;
  const hasText = file.content !== null && !file.loading && !NON_TEXT_KINDS.has(file.kind);
  /** CodeMirror shows: code/text always, a rendered kind on "raw", anything while editing */
  const codeView = hasText && (editing || (!file.error && (raw || !RENDERED_KINDS.has(file.kind))));
  // the store's own flags (read loosely: the type gains them in parallel) —
  // conflict: a save was refused because the file changed on disk since it was opened;
  // stale: the file changed on disk while this tab held unsaved edits
  const flags = file as OpenFile & { conflict?: boolean; stale?: boolean };
  const conflict = flags.conflict === true;
  const diverged = conflict || flags.stale === true;

  function startDrag(e: ReactPointerEvent<HTMLDivElement>) {
    e.preventDefault();
    const startX = e.clientX;
    const startWidth = width;
    setDragging(true);
    const move = (ev: PointerEvent) => setWidth(clampWidth(startWidth + (startX - ev.clientX)));
    const up = () => {
      setDragging(false);
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  }

  /** Close a tab, stopping first if it holds unsaved edits (F1). */
  function requestCloseTab(f: OpenFile) {
    if (f.dirty) setPendingClose({ kind: 'tab', path: f.path });
    else closeFile(f.path);
  }

  /** F4: middle-click on a tab closes it (through the F1 dirty guard). */
  function auxCloseTab(e: ReactMouseEvent, f: OpenFile) {
    if (e.button !== 1) return;
    e.preventDefault();
    requestCloseTab(f);
  }

  /**
   * G2: `saveFile` reports failures on the file record instead of throwing, so
   * re-throw here — otherwise the button would flash "Saved" over an error.
   */
  async function runSave(path: string, force = false) {
    await save.run(async () => {
      // `force` skips the server's "changed on disk since you opened it" check
      await saveFile(path, force ? { force: true } : undefined);
      // failures land on the record as `error`; a tab still dirty after a good save just
      // means typing went on during it — that is not a failure
      const after = useStore.getState().openFiles.find((f) => f.path === path);
      if (after?.error) throw new Error(after.error);
    });
  }

  /** Throw away this tab's edits and show what is on disk now. */
  function reloadFromDisk(path: string) {
    void refreshFile(path, { discard: true });
  }

  /** Mod-s in the editor: the Save button's own path, and only when there is something to save. */
  function saveFromKeyboard() {
    if (!editing || !editable || save.state === 'saving') return;
    // read the store, not this render — the keystroke may beat the re-render
    if (!useStore.getState().openFiles.find((f) => f.path === file.path)?.dirty) return;
    void runSave(file.path);
  }

  /** Close the whole panel, stopping first if any tab holds unsaved edits (F1). */
  function requestClosePanel() {
    if (dirtyFiles.length > 0) setPendingClose({ kind: 'panel' });
    else setPanelOpen(false);
  }

  function confirmClose() {
    if (!pendingClose) return;
    if (pendingClose.kind === 'tab') closeFile(pendingClose.path);
    else setPanelOpen(false);
    setPendingClose(null);
  }

  async function copyPath(p: string) {
    try {
      await navigator.clipboard.writeText(p);
      setCopied(true);
      setTimeout(() => setCopied(false), 1200);
    } catch {}
  }

  function CsvTable({ text }: { text: string }) {
    const delim = file.path.endsWith('.tsv') ? '\t' : ',';
    const rows = text.split(/\r?\n/).filter((l) => l.length > 0).slice(0, 501);
    const parse = (line: string): string[] => {
      const out: string[] = [];
      let cur = '';
      let q = false;
      for (let i = 0; i < line.length; i++) {
        const ch = line[i];
        if (q) {
          if (ch === '"' && line[i + 1] === '"') (cur += '"'), i++;
          else if (ch === '"') q = false;
          else cur += ch;
        } else if (ch === '"') q = true;
        else if (ch === delim) out.push(cur), (cur = '');
        else cur += ch;
      }
      out.push(cur);
      return out;
    };
    const [head, ...body] = rows.map(parse);
    return (
      <div className="overflow-x-auto">
        <table className="w-full border-collapse text-[12.5px]">
          <thead>
            <tr>
              {head?.map((h, i) => (
                <th key={i} className="border border-border bg-secondary/60 px-2 py-1 text-left font-semibold">{h}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {body.map((r, ri) => (
              <tr key={ri}>
                {r.map((c, ci) => (
                  <td key={ci} className="border border-border px-2 py-1 align-top">{c}</td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
        {rows.length > 500 && <div className="py-2 text-xs text-muted-foreground">first 500 rows shown — use raw for the rest</div>}
      </div>
    );
  }

  function DirExplorer({ f }: { f: OpenFile }) {
    const home = useStore.getState().home;
    const openFile = useStore.getState().openFile;
    const atRoot = f.path === '/' || (home && f.path === home);
    const parent = f.path.split('/').slice(0, -1).join('/') || '/';
    const nav = (p: string) => void openFile(p, { replace: f.path });
    return (
      <div className="-mx-1">
        {!atRoot && (
          <button
            onClick={() => nav(parent)}
            className="tap-row flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-[13px] text-muted-foreground"
          >
            <FolderOpen size={14} className="shrink-0" />
            ..
          </button>
        )}
        {(f.entries ?? []).map((e) => {
          const child = `${f.path.replace(/\/$/, '')}/${e.name}`;
          return (
            <button
              key={e.name}
              onClick={() => (e.dir ? nav(child) : void openFile(child))}
              title={child}
              className="tap-row group/row flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-[13px]"
            >
              {e.dir ? (
                <Folder size={14} weight="fill" className="shrink-0 text-accent-foreground/70" />
              ) : (
                <FileIcon size={14} className="shrink-0 text-muted-foreground" />
              )}
              <span className={cn('min-w-0 flex-1 truncate', e.name.startsWith('.') && 'text-muted-foreground')}>
                {e.name}
              </span>
              {!e.dir && <span className="shrink-0 text-[11px] tabular-nums text-muted-foreground">{fmtSize(e.size)}</span>}
              {!e.dir && (
                <a
                  href={`/api/file/raw?path=${encodeURIComponent(child)}&download=1`}
                  download={e.name}
                  onClick={(ev) => ev.stopPropagation()}
                  title={`Download ${e.name}`}
                  className="shrink-0 rounded p-1 text-muted-foreground opacity-0 transition-opacity group-hover/row:opacity-100 hover:text-foreground"
                >
                  <DownloadSimple size={13} />
                </a>
              )}
            </button>
          );
        })}
        {(f.entries ?? []).length === 0 && (
          <div className="px-2 py-3 text-center text-xs text-muted-foreground">empty folder</div>
        )}
        {f.truncated && (
          <div className="px-2 py-2 text-xs text-muted-foreground">showing the first 500 of {f.size} entries</div>
        )}
      </div>
    );
  }

  function body() {
    if (file.loading) return <SkeletonLines />;
    if (file.error)
      return (
        <Alert variant="destructive" className="items-center">
          <Warning />
          <div className="min-w-0 flex-1 text-sm break-words">{file.error}</div>
          <Button variant="outline" size="xs" onClick={() => void refreshFile(file.path)} className="shrink-0">
            <ArrowsClockwise size={14} />
            Retry
          </Button>
        </Alert>
      );
    if (file.kind === 'dir') return <DirExplorer f={file} />;
    if (file.kind === 'image')
      return <img src={rawUrl} alt={baseName(file.path)} className="max-w-full rounded-md border border-border" />;
    if (file.kind === 'pdf')
      return (
        <iframe
          src={rawUrl}
          title={baseName(file.path)}
          className="h-full min-h-[70vh] w-full rounded-md border border-border bg-white"
        />
      );
    if (file.kind === 'audio')
      return (
        <div className="grid place-items-center py-10">
          <audio controls src={rawUrl} className="w-full max-w-md" />
        </div>
      );
    if (file.kind === 'video') return <video controls src={rawUrl} className="max-h-[70vh] w-full rounded-md border border-border bg-black" />;
    if (file.kind === 'html' && !raw && !editing && file.content !== null)
      return (
        <iframe
          // allow-scripts WITHOUT allow-same-origin: the page runs on an opaque
          // origin, so it can draw itself (generated pages routinely build their
          // SVG in a script) but cannot read the session cookie or reach the
          // console around it. /api/preview keeps the path in the URL so the
          // page's relative assets resolve.
          sandbox="allow-scripts allow-popups"
          src={previewUrl}
          title={baseName(file.path)}
          className="h-full min-h-[70vh] w-full rounded-md border border-border bg-white"
        />
      );
    if (file.kind === 'csv' && !raw && !editing && file.content !== null) return <CsvTable text={file.content} />;
    if (file.kind === 'binary' || file.content === null)
      return (
        <Alert>
          <Warning />
          <div className="flex-1 text-sm text-muted-foreground">
            No inline viewer for this file type ({fmtSize(file.size)}).
          </div>
          <Button asChild variant="outline" size="xs" className="shrink-0">
            <a href={`${rawUrl}&download=1`}>Download</a>
          </Button>
        </Alert>
      );
    return (
      <>
        {file.truncated && (
          <Alert className="mb-3 border-highlight/40 bg-highlight/10 text-highlight">
            <Warning />
            <div className="text-sm">
              Showing the first 2 MB of {fmtSize(file.size)} — editing is disabled so a save can’t truncate the file.
            </div>
          </Alert>
        )}
        {/* only a rendered markdown file gets here — every source view is the CodeEditor */}
        <Markdown text={file.content} />
      </>
    );
  }

  return (
    <>
      {/* §14a: a drawer needs a way out that is not the ✕ — the scrim honours the F1 dirty guard */}
      {drawer && (
        <div
          onClick={requestClosePanel}
          aria-hidden
          className="motion-fast fixed inset-0 z-40 bg-black/60 animate-in fade-in-0"
        />
      )}
      <aside
        // F3: the panel slides in from the right instead of teleporting into place.
        // §13: never steal focus from the composer — the panel root is not tabbable.
        tabIndex={-1}
        className={cn(
          'relative flex h-full shrink-0 flex-col border-l border-border outline-none',
          'motion-base animate-in slide-in-from-right-4 fade-in-0',
          dragging && 'select-none',
          // §14a: a 420px drawer on a 375px phone leaves a 48px sliver of chat that is
          // useful to nobody — below sm the preview takes the screen and the ✕ / scrim
          // bring the chat back.
          drawer
            ? 'safe-t fixed inset-y-0 right-0 z-40 w-full bg-card shadow-2xl sm:w-[min(420px,100vw-48px)]'
            : 'bg-card/40',
        )}
        style={drawer ? undefined : { width }}
      >
        {/* F2: a 1px hitbox was pure luck — 6px to grab, a 2px bar to see. Meaningless on a drawer. */}
        {!drawer && (
          <div
            onPointerDown={startDrag}
            role="separator"
            aria-orientation="vertical"
            aria-label="Resize preview panel"
            title="Drag to resize"
            className="group absolute inset-y-0 -left-[3px] z-40 flex w-1.5 cursor-col-resize justify-center"
          >
            <span
              className={cn(
                'w-0.5 transition-colors duration-[var(--motion-fast)] ease-[var(--motion-ease)]',
                dragging ? 'bg-ring' : 'bg-border group-hover:bg-ring',
              )}
            />
          </div>
        )}

        {/* F4: beyond ~3 tabs the strip scrolls; the fades say there is more either way */}
        <div className="relative shrink-0 border-b border-border">
          <div
            ref={tabsRef}
            onScroll={syncTabFade}
            className="flex flex-nowrap items-end gap-0.5 overflow-x-auto px-1 pt-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
          >
            {openFiles.map((f) => (
              <div
                key={f.path}
                onMouseDown={(e) => e.button === 1 && e.preventDefault()}
                onAuxClick={(e) => auxCloseTab(e, f)}
                className={cn(
                  'flex shrink-0 items-center gap-1 rounded-t-md border border-b-2 px-2 py-1 text-xs',
                  'transition-colors duration-[var(--motion-fast)] ease-[var(--motion-ease)]',
                  f.path === file.path
                    ? 'border-border border-b-highlight bg-card text-foreground'
                    : 'border-transparent text-muted-foreground hover:bg-accent/40 hover:text-foreground',
                )}
              >
                <button
                  onClick={() => setActiveFile(f.path)}
                  className="max-w-36 truncate py-1 touch:py-2"
                  title={`${f.path} — middle-click to close`}
                >
                  {baseName(f.path)}
                </button>
                {f.dirty && <Circle weight="fill" className="size-2 shrink-0 text-highlight" aria-label="unsaved" />}
                <button
                  onClick={() => requestCloseTab(f)}
                  className="shrink-0 p-1 text-muted-foreground transition-colors duration-[var(--motion-fast)] ease-[var(--motion-ease)] hover:text-destructive"
                  aria-label={`Close ${baseName(f.path)}`}
                >
                  <X size={12} />
                </button>
              </div>
            ))}
          </div>
          <div
            aria-hidden
            className={cn(
              'pointer-events-none absolute inset-y-0 left-0 w-5 bg-gradient-to-r from-background to-transparent',
              'transition-opacity duration-[var(--motion-fast)] ease-[var(--motion-ease)]',
              tabFade.left ? 'opacity-100' : 'opacity-0',
            )}
          />
          <div
            aria-hidden
            className={cn(
              'pointer-events-none absolute inset-y-0 right-0 w-5 bg-gradient-to-l from-background to-transparent',
              'transition-opacity duration-[var(--motion-fast)] ease-[var(--motion-ease)]',
              tabFade.right ? 'opacity-100' : 'opacity-0',
            )}
          />
        </div>

        <div className="flex shrink-0 items-center gap-1 border-b border-border px-2 py-1.5">
          <span className="mono min-w-0 flex-1 truncate text-[13px]" title={file.path}>
            {baseName(file.path)}
          </span>
          {/* F5: "live" never said what it meant, and it lies while a draft is dirty —
              watching pauses until the edits land, so the badge says so. */}
          {(live || file.dirty) && (
            <Tooltip>
              <TooltipTrigger asChild>
                <Badge
                  variant={file.dirty ? 'outline' : 'secondary'}
                  className={cn('shrink-0 gap-1 font-normal', file.dirty && 'border-highlight/50 bg-highlight/15 text-highlight')}
                >
                  {file.dirty ? (
                    <PencilSimple className="size-2.5" weight="fill" />
                  ) : (
                    <Circle weight="fill" className="size-1.5 text-primary" />
                  )}
                  {file.dirty ? 'edited' : 'live'}
                </Badge>
              </TooltipTrigger>
              <TooltipContent>
                {file.dirty
                  ? 'Unsaved edits — auto-refresh pauses until you save'
                  : 'Auto-refreshes when the file changes on disk'}
              </TooltipContent>
            </Tooltip>
          )}
          {(file.kind === 'markdown' || file.kind === 'html' || file.kind === 'csv') && !editing && file.content !== null && (
            <Button variant="ghost" size="xs" onClick={() => setRaw(!raw)} title="Toggle rendered / source view">
              {raw ? 'rendered' : 'raw'}
            </Button>
          )}
          {codeView && (
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  variant="ghost"
                  size="icon-sm"
                  onClick={() => editorRef.current?.toggleSearch()}
                  aria-label="Find in file"
                  aria-pressed={searchOpen}
                  className={cn('touch:size-9', searchOpen && 'bg-accent text-accent-foreground')}
                >
                  <MagnifyingGlass size={14} weight={searchOpen ? 'bold' : 'regular'} />
                </Button>
              </TooltipTrigger>
              <TooltipContent>{searchOpen ? 'Close find' : 'Find in file'}</TooltipContent>
            </Tooltip>
          )}
          {codeView && (
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  variant="ghost"
                  size="icon-sm"
                  onClick={() => setWrap(!wrap)}
                  aria-label="Wrap lines"
                  aria-pressed={wrap}
                  className={cn('touch:size-9', wrap && 'bg-accent text-accent-foreground')}
                >
                  <ArrowUDownLeft size={14} weight={wrap ? 'bold' : 'regular'} />
                </Button>
              </TooltipTrigger>
              <TooltipContent>{wrap ? 'Wrap lines: on' : 'Wrap lines: off'}</TooltipContent>
            </Tooltip>
          )}
          <Tooltip>
            <TooltipTrigger asChild>
              <Button variant="ghost" size="icon-sm" onClick={() => void copyPath(file.path)} aria-label="Copy path">
                <Copy size={14} />
              </Button>
            </TooltipTrigger>
            <TooltipContent>{copied ? 'Copied' : 'Copy path'}</TooltipContent>
          </Tooltip>
          {vscodeOn && file.kind !== 'dir' && (
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  variant="ghost"
                  size="icon-sm"
                  aria-label="Open in VS Code"
                  onClick={() => void useStore.getState().openInVSCode(file.path, file.gotoLine?.line)}
                >
                  <Code size={14} />
                </Button>
              </TooltipTrigger>
              <TooltipContent>Open in VS Code</TooltipContent>
            </Tooltip>
          )}
          {/* Any file can be downloaded, not only the ones nothing can render */}
          <Tooltip>
            <TooltipTrigger asChild>
              <Button asChild variant="ghost" size="icon-sm" aria-label="Download file">
                <a href={`${rawUrl}&download=1`} download={baseName(file.path)}>
                  <DownloadSimple size={14} />
                </a>
              </Button>
            </TooltipTrigger>
            <TooltipContent>Download</TooltipContent>
          </Tooltip>
          {/* G2: the same idle → saving → "Saved" beat as ConfigCenter and Settings */}
          {editable && editing && (
            <Button
              size="xs"
              onClick={() => void runSave(file.path)}
              disabled={save.state === 'saving' || (!file.dirty && save.state !== 'saved')}
              className="font-semibold"
            >
              {save.state === 'saving' ? (
                <CircleNotch size={14} className="animate-spin" />
              ) : save.state === 'saved' ? (
                <Check size={14} weight="bold" />
              ) : (
                <FloppyDisk size={14} />
              )}
              {save.state === 'saved' ? 'Saved' : 'Save'}
            </Button>
          )}
          {editable && (
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  variant="ghost"
                  size="icon-sm"
                  onClick={() => setEditing(!editing)}
                  aria-label={editing ? 'Stop editing' : 'Edit file'}
                  className={cn(editing && 'bg-accent text-accent-foreground')}
                >
                  <PencilSimple size={14} weight={editing ? 'fill' : 'regular'} />
                </Button>
              </TooltipTrigger>
              <TooltipContent>{editing ? 'Stop editing' : 'Edit'}</TooltipContent>
            </Tooltip>
          )}
          <Tooltip>
            <TooltipTrigger asChild>
              <Button variant="ghost" size="icon-sm" onClick={requestClosePanel} aria-label="Close panel" className="touch:size-9">
                <X size={16} />
              </Button>
            </TooltipTrigger>
            <TooltipContent>Close panel</TooltipContent>
          </Tooltip>
        </div>

        {diverged && (
          <Alert className="mx-3 mt-3 w-auto shrink-0 flex-wrap items-center border-highlight/40 bg-highlight/10 text-highlight" role="alert">
            <Warning />
            <div className="min-w-0 flex-1 basis-48 text-sm break-words">
              {conflict
                ? (file.error ?? 'This file changed on disk after you opened it, so your save was not written.')
                : 'This file changed on disk while you were editing it. Saving will replace what is there now.'}
            </div>
            <div className="flex shrink-0 flex-wrap gap-1.5">
              <Button variant="outline" size="xs" onClick={() => void runSave(file.path, true)} disabled={save.state === 'saving'}>
                <FloppyDisk size={14} />
                Overwrite with my version
              </Button>
              <Button variant="outline" size="xs" onClick={() => setPendingReload(file.path)} disabled={save.state === 'saving'}>
                <ArrowsClockwise size={14} />
                Reload from disk
              </Button>
            </div>
          </Alert>
        )}
        {codeView ? (
          <div className="flex min-h-0 flex-1 flex-col">
            {editing && file.error && !conflict && (
              <Alert variant="destructive" className="mx-3 mt-3 w-auto shrink-0">
                <Warning />
                <div className="min-w-0 flex-1 text-sm break-words">{file.error}</div>
              </Alert>
            )}
            {file.truncated && (
              <Alert className="mx-3 mt-3 w-auto shrink-0 border-highlight/40 bg-highlight/10 text-highlight">
                <Warning />
                <div className="text-sm">
                  Showing the first 2 MB of {fmtSize(file.size)} — editing is disabled so a save can’t truncate the file.
                </div>
              </Alert>
            )}
            <Suspense
              fallback={
                <div className="p-3">
                  <SkeletonLines />
                </div>
              }
            >
              {/* the draft is the text: it equals `content` until something is typed,
                  and unsaved edits stay visible (read-only) after leaving edit mode */}
              <CodeEditor
                ref={editorRef}
                value={file.draft}
                path={file.path}
                readOnly={!(editing && editable)}
                onChange={(text) => setFileDraft(file.path, text)}
                onSave={saveFromKeyboard}
                gotoLine={file.gotoLine ?? null}
                wrap={wrap}
                onSearchOpenChange={setSearchOpen}
                // §14: iOS zooms into any focused text under 16px — same rule as the old textarea
                className={cn('flex-1', editing && editable && 'max-md:text-base')}
              />
            </Suspense>
          </div>
        ) : (
          <div className="min-h-0 flex-1 overflow-auto p-3">{body()}</div>
        )}

        <div className="safe-b flex shrink-0 items-center gap-2 border-t border-border px-3 py-1 text-[11px] text-muted-foreground">
          <span className="truncate" title={file.path}>
            {file.path}
          </span>
          <span className="ml-auto shrink-0 tabular-nums">{fmtSize(file.size)}</span>
          {file.dirty && <span className="shrink-0 text-highlight">unsaved</span>}
        </div>

        <ConfirmDialog
          open={pendingReload !== null}
          onOpenChange={(o) => !o && setPendingReload(null)}
          title={`Reload ${pendingReload ? baseName(pendingReload) : 'this file'} from disk?`}
          description="Your unsaved edits in this tab are thrown away and replaced by what is on disk now. This cannot be undone."
          confirmLabel="Reload from disk"
          cancelLabel="Keep my edits"
          onConfirm={() => {
            if (pendingReload) reloadFromDisk(pendingReload);
          }}
        />

        {/* F1: unsaved edits can no longer vanish on a single misclick */}
        <Dialog open={pendingClose !== null} onOpenChange={(o) => !o && setPendingClose(null)}>
          <DialogContent className="sm:max-w-sm">
            <DialogHeader>
              <DialogTitle>
                Discard changes to{' '}
                {pendingClose?.kind === 'tab'
                  ? baseName(pendingClose.path)
                  : dirtyFiles.length === 1
                    ? baseName(dirtyFiles[0].path)
                    : `${dirtyFiles.length} files`}
                ?
              </DialogTitle>
              <DialogDescription>
                {pendingClose?.kind === 'tab'
                  ? 'This tab has edits that were never saved. Closing it throws them away.'
                  : `Still unsaved: ${dirtyFiles.map((f) => baseName(f.path)).join(', ')}. Closing the panel leaves those edits unsaved — they stay in their tabs until you close them.`}
              </DialogDescription>
            </DialogHeader>
            <DialogFooter>
              <Button variant="outline" size="sm" onClick={() => setPendingClose(null)}>
                Keep editing
              </Button>
              <Button variant="destructive" size="sm" onClick={confirmClose}>
                Discard
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      </aside>
    </>
  );
}
