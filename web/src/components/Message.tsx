import { memo, useEffect, useRef, useState, type ComponentProps, type ReactNode } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { rehypeHighlightLite } from '@/lib/highlight';
import { MermaidBlock } from './Mermaid';
import { ArrowSquareOut, CheckCircle, CircleNotch, File, GearSix, Plugs, XCircle } from '@phosphor-icons/react';
import { useStore } from '../store';
import CollapseCaret from './CollapseCaret';
import type { ChatItem } from '../types';
import { Badge } from '@/components/ui/badge';
import { cn } from '@/lib/utils';
import Robo, { roboFor } from './Robo';
import { openRelativePath } from '@/lib/pathResolve';
import { newTabProps } from '@/lib/externalLinks';
import { structuredPatch } from 'diff';
import DiffView, { DiffStat, type DiffFile, type DiffHunk, type DiffLine } from './DiffView';

/**
 * M1: settled content fades and rises 4px, once, on mount. The live streaming
 * buffer and the thinking shimmer are deliberately NOT wrapped in this — they
 * repaint on every delta and would strobe.
 */
const ENTER = 'animate-in fade-in-0 slide-in-from-bottom-1 motion-fast';

/** Shape of an absolute (or `~/`) filesystem path we are willing to turn into a clickable chip. */
const ABS_PATH_RE = /^(~\/|\/)[\w./@+-]+$/;
/** A last segment that names a file: `name.ext` (the extension starts with a letter, so not `v1.2`) or a dotfile. */
const FILE_BASE_RE = /^(?:\.[A-Za-z][\w.-]*|[\w@+-][\w.@+-]*\.[A-Za-z][\w-]*)$/;

/** `path:LINE`, `path:LINE:COL`, `path:START-END` — how compilers, linters and Claude point at lines. */
const LINE_SUFFIX_RE = /^(.+?):(\d+)(?::\d+|-\d+)?$/;
/** A bare file name worth a chip on its own (`Sources.tsx`): source files, not `v1.2` or `e.g.` */
const CODE_EXT_RE = /\.(py|pyi|ts|tsx|js|jsx|mjs|cjs|json|md|mdx|ya?ml|toml|j2|jinja2?|html?|css|scss|sql|sh|go|rs|java|kt|swift|rb|php|c|h|cpp|hpp|cs|ini|cfg|conf|env\.example|lock|txt|csv|xml|proto|graphql|vue|svelte)$/i;
/** A relative path: optional `./` / `../` steps, then segments that may start with a dot (`.claude/settings.json`). */
const REL_PATH_RE = /^(?:\.{1,2}\/)*[\w@.-][\w.@+-]*(?:\/[\w@.-][\w.@+-]*)*$/;
/** `example.com:443` is a host and port, not line 443 of a file — and `example.com/a.js` is a URL, not a folder. */
const HOST_RE = /^[^/]+\.(com|org|net|io|dev|ai|app|co|edu|gov|info|xyz|me|in|uk|de|cloud|tech|site|online|local|internal|lan|localhost)$/i;
/** Dotfiles that are a file by themselves; a bare `.ts` or `.json` is talk about an extension. */
const BARE_DOTFILE_RE = /^\.(?:env(?:\.[\w-]+)*|gitignore|gitattributes|gitmodules|dockerignore|npmrc|nvmrc|editorconfig|bashrc|zshrc|profile|[A-Za-z][\w-]*\.[\w.-]+)$/;
/** Product names that end in `.js`: `Node.js`, `Next.js`, `D3.js` (capitalised) and the usual lowercase spellings. */
const PRODUCT_JS_RE = /^(?:[A-Z][A-Za-z0-9]*|node|next|nuxt|vue|react|d3|three|express|ember|backbone|angular|knockout|chart|p5|alpine|solid|moment|discord|electron|socket\.io)\.js$/;

function isAbsolutePathRef(path: string, hasLine: boolean): boolean {
  // `//cdn.x.com/a.js` is a protocol-relative URL
  if (!ABS_PATH_RE.test(path) || path.startsWith('//')) return false;
  if (path.startsWith('~/')) return true;
  const home = useStore.getState().home.replace(/\/+$/, '');
  if (home && (path === home || path.startsWith(home + '/'))) return true;
  // elsewhere, only something that names a file — `/api/v1.2/users` is a route
  const base = path.slice(path.lastIndexOf('/') + 1);
  return FILE_BASE_RE.test(base) || (hasLine && base !== '');
}

function isRelativePathRef(path: string, hasLine: boolean): boolean {
  if (!REL_PATH_RE.test(path)) return false;
  const body = path.replace(/^(?:\.{1,2}\/)+/, '');
  const explicit = body !== path; // `./x.py`, `../x.ts`
  const segs = body.split('/');
  const base = segs[segs.length - 1];
  if (segs.some((seg) => seg === '.' || seg === '..')) return false;
  if (!explicit && HOST_RE.test(segs[0])) return false;
  // inside a folder any extension will do: `assets/logo.svg`, `deploy/x.service`, `docs/a.pdf`
  if (explicit || segs.length > 1) return FILE_BASE_RE.test(base);
  // a bare name: a known dotfile, or a source-file name. Words with a dot (`e.g.`, `v1.2`)
  // and `name.tld:3000` (a host and port, not a line) are too often not files.
  if (base.startsWith('.')) return BARE_DOTFILE_RE.test(base);
  if (!CODE_EXT_RE.test(base)) return false;
  return hasLine || !PRODUCT_JS_RE.test(base);
}

/** What a path chip opens: the path, plus a line when the text names one. */
function pathRef(text: string): { path: string; line?: number } | null {
  if (text.includes('://')) return null;
  const m = LINE_SUFFIX_RE.exec(text);
  const path = m ? m[1] : text;
  const line = m ? Number(m[2]) : undefined;
  const ok = path.startsWith('/') || path.startsWith('~/') ? isAbsolutePathRef(path, !!line) : isRelativePathRef(path, !!line);
  return ok ? { path, line } : null;
}

/** Absolute paths open as they are; a relative one is resolved (see lib/pathResolve). */
function openPathRef(ref: { path: string; line?: number }) {
  const opts = ref.line ? { line: ref.line } : undefined;
  if (ref.path.startsWith('/') || ref.path.startsWith('~/')) {
    void useStore.getState().openFile(ref.path, opts);
    return;
  }
  if (ref.path.startsWith('../')) {
    // above the chat's folder there is nothing to search: it is that folder's relative, plainly
    const s = useStore.getState();
    const cwd = (s.activeChatId ? s.chats[s.activeChatId]?.cwd : undefined) ?? s.home;
    const parts = cwd.split('/').filter(Boolean);
    for (const seg of ref.path.split('/')) {
      if (seg === '..') parts.pop();
      else if (seg !== '.' && seg !== '') parts.push(seg);
    }
    void s.openFile('/' + parts.join('/'), opts);
    return;
  }
  void openRelativePath(ref.path, ref.line);
}

/**
 * Inline `code` that reads like a path becomes a chip that opens the preview
 * panel — at the line, for `path:LINE`. Everything else renders exactly as
 * before — in particular fenced blocks keep the `language-*` class the
 * markdown parser puts there.
 */
function PathAwareCode({ className, children, node: _node, ...props }: ComponentProps<'code'> & { node?: unknown }) {
  const text = String(children ?? '');
  const target = !className && !text.includes('\n') ? pathRef(text.trim()) : null;
  if (target) {
    return (
      <code
        {...props}
        role="button"
        tabIndex={0}
        title={`Open ${target.path}${target.line ? ` at line ${target.line}` : ''} in the preview panel`}
        onClick={() => openPathRef(target)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            openPathRef(target);
          }
        }}
        // M3: a real chip (see .path-chip in index.css — the generic `.md code`
        // rule is unlayered and would otherwise repaint any utility we set here)
        className="path-chip"
      >
        <File size={12} className="shrink-0 opacity-70" />
        {children}
      </code>
    );
  }
  return (
    <code className={className} {...props}>
      {children}
    </code>
  );
}

/** The bits of a hast element this file needs — react-markdown hands each
 *  component the node it came from, which is the only reliable place to read a
 *  fence's language and its raw text (by the time it is `children`, the code
 *  element has already been swapped for `PathAwareCode`). */
interface HastNode {
  type: string;
  tagName?: string;
  value?: string;
  properties?: Record<string, unknown>;
  children?: HastNode[];
}

/** The source of a ```mermaid fence, or null for every other `pre`. */
function mermaidSource(node: unknown): string | null {
  const code = (node as HastNode | undefined)?.children?.find((c) => c.tagName === 'code');
  if (!code) return null;
  const raw = code.properties?.className;
  const classes = Array.isArray(raw) ? raw.map(String) : typeof raw === 'string' ? raw.split(/\s+/) : [];
  if (!classes.includes('language-mermaid')) return null;
  return (code.children ?? []).map((c) => (c.type === 'text' ? (c.value ?? '') : '')).join('');
}

/**
 * A fenced block is a diagram when it says it is, and a code block otherwise.
 * The fallback handed to `MermaidBlock` is this same `<pre>` — a mermaid fence
 * that will not parse (half-streamed, or a syntax mermaid does not know) reads
 * as the code it is rather than as a failure.
 */
function Pre({ node, children, ...props }: ComponentProps<'pre'> & { node?: unknown }) {
  const chart = mermaidSource(node);
  const block = <pre {...props}>{children}</pre>;
  return chart === null ? block : <MermaidBlock chart={chart} fallback={block} />;
}

/** A markdown link opens in a new tab, never in place of the console (see `lib/externalLinks.ts`). */
function MdLink({ node: _node, href, ...props }: ComponentProps<'a'> & { node?: unknown }) {
  return <a {...props} href={href} {...newTabProps(href)} />;
}

export const Markdown = memo(function Markdown({ text }: { text: string }) {
  return (
    <div className="md text-[14px]">
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        rehypePlugins={[rehypeHighlightLite]}
        components={{ code: PathAwareCode, pre: Pre, a: MdLink }}
      >
        {text}
      </ReactMarkdown>
    </div>
  );
});

/**
 * M2: one 16px box, three states stacked in the same grid cell — the icon
 * crossfades instead of swapping, so a completing tool never nudges the row.
 */
function ToolStatus({ done, isError }: { done: boolean; isError?: boolean }) {
  const fade = 'col-start-1 row-start-1 transition-opacity duration-[var(--motion-fast)] ease-[var(--motion-ease)]';
  return (
    <span className="grid size-4 shrink-0 place-items-center" aria-hidden>
      <CircleNotch size={14} className={cn(fade, done ? 'opacity-0' : 'animate-spin text-highlight opacity-100')} />
      <CheckCircle
        size={14}
        weight="fill"
        className={cn(fade, 'text-primary', done && !isError ? 'opacity-100' : 'opacity-0')}
      />
      <XCircle size={14} weight="fill" className={cn(fade, 'text-destructive', done && isError ? 'opacity-100' : 'opacity-0')} />
    </span>
  );
}

/**
 * M2: a capped `<pre>` that says so — a bottom fade appears only while there is
 * more below, and goes away once you reach the end.
 */
function ScrollPre({ className, children }: { className?: string; children: ReactNode }) {
  const ref = useRef<HTMLPreElement>(null);
  const [more, setMore] = useState(false);
  function measure(): void {
    const el = ref.current;
    if (el) setMore(el.scrollHeight - el.scrollTop - el.clientHeight > 8);
  }
  useEffect(measure, [children]);
  return (
    <div className="relative">
      <pre ref={ref} onScroll={measure} className={className}>
        {children}
      </pre>
      <div
        aria-hidden
        className={cn(
          'pointer-events-none absolute inset-x-0 bottom-0 h-6 bg-gradient-to-t from-card to-transparent transition-opacity duration-[var(--motion-fast)] ease-[var(--motion-ease)]',
          more ? 'opacity-100' : 'opacity-0',
        )}
      />
    </div>
  );
}

function ToolCard({ item }: { item: Extract<ChatItem, { kind: 'tool_use' }> }) {
  const [open, setOpen] = useState(false);
  const inputStr = JSON.stringify(item.input, null, 2);
  const filePath = typeof (item.input as any)?.file_path === 'string' ? ((item.input as any).file_path as string) : null;
  // AskUserQuestion's input is a nested block of questions and options — as raw
  // JSON it is a wall of text describing a form you already filled in. Show the
  // headers, and what was actually chosen.
  const asked = item.name === 'AskUserQuestion' ? askedSummary(item.input) : null;
  const oneLiner = asked
    ? asked.headers.join(' · ')
    : typeof (item.input as any)?.command === 'string'
      ? (item.input as any).command
      : filePath
        ? filePath
        : inputStr.length < 80
          ? inputStr.replace(/\s+/g, ' ')
          : '';
  const isMcp = item.name.startsWith('mcp__');
  // a subagent launch gets its robot — the same one its row in the running-agents dock shows
  const isAgentTool = item.name === 'Agent' || item.name === 'Task';
  // Edit / MultiEdit / Write read as a diff, with +N −M on the collapsed row
  const change = toolChange(item.name, item.input);

  return (
    // data-tool-use-id: the running-agents dock scrolls an agent's card into view by it
    <div data-tool-use-id={item.toolUseId} className={cn('my-1.5 overflow-hidden rounded-lg border border-border bg-card/80 text-[13px] transition-shadow duration-[var(--motion-base)]', ENTER)}>
      {/* a row rather than one big button: the preview control must not nest inside it */}
      <div className="flex w-full items-center gap-2 px-3 py-1.5">
        <button onClick={() => setOpen(!open)} className="tap-row -mx-1 flex min-w-0 flex-1 items-center gap-2 rounded-md px-1 text-left">
          <ToolStatus done={item.done} isError={item.isError} />
          {isMcp && <Plugs size={14} className="shrink-0 text-muted-foreground" />}
          {isAgentTool && <Robo kind={roboFor(item.toolUseId)} size={18} mood={item.done ? 'idle' : 'thinking'} className="shrink-0" />}
          <span className="shrink-0 font-semibold">{item.name.replace(/^mcp__/, '')}</span>
          <span className="mono flex-1 truncate text-muted-foreground">{oneLiner}</span>
          {item.subCount ? (
            <span className="shrink-0 text-[11px] text-accent-foreground">· {item.subCount} agent events</span>
          ) : null}
          {change && <DiffStat added={change.added} removed={change.removed} />}
          <CollapseCaret open={open} className="text-muted-foreground/60" />
        </button>
        {filePath && (
          <button
            onClick={(e) => {
              e.stopPropagation();
              void useStore.getState().openFile(filePath);
            }}
            title="Preview this file"
            aria-label="Preview this file"
            className="shrink-0 rounded-sm p-0.5 text-muted-foreground hover:text-accent-foreground"
          >
            <ArrowSquareOut size={14} />
          </button>
        )}
      </div>
      {open && (
        <div className="space-y-2 border-t border-border px-3 py-2">
          {asked ? (
            <dl className="space-y-2 text-[12px]">
              {asked.rows.map((row) => (
                <div key={row.question}>
                  <dt className="text-muted-foreground">{row.question}</dt>
                  <dd className="font-medium text-foreground">{row.answer || 'not answered'}</dd>
                </div>
              ))}
            </dl>
          ) : change && filePath ? (
            <div className="max-h-[28rem] overflow-y-auto overscroll-contain rounded-lg">
              <DiffView
                diff={[change.file]}
                lineNumbers={change.exactLines}
                maxLines={400}
                onOpenFile={() => void useStore.getState().openFile(filePath)}
                onOpenLine={change.exactLines ? (line) => void useStore.getState().openFile(filePath, { line }) : undefined}
              />
            </div>
          ) : (
            <ScrollPre className="mono max-h-48 overflow-y-auto text-[12px] whitespace-pre-wrap text-secondary-foreground">
              {inputStr}
            </ScrollPre>
          )}
          {item.result !== undefined && (
            <ScrollPre className="mono max-h-64 overflow-y-auto border-t border-border pt-2 text-[12px] whitespace-pre-wrap text-muted-foreground">
              {item.result.length > 8000 ? item.result.slice(0, 8000) + '\n…(truncated)' : item.result}
            </ScrollPre>
          )}
        </div>
      )}
    </div>
  );
}

/** A file-changing tool call, as a diff the card can draw. */
interface ToolChange {
  file: DiffFile;
  added: number;
  removed: number;
  /** line numbers are real file lines (Write); an Edit only knows its snippet, so it shows none */
  exactLines: boolean;
}

/** One diff per tool input object — the card re-renders on every stream tick; the diff need not. */
const toolChangeCache = new WeakMap<object, ToolChange | null>();

function toolChange(name: string, input: unknown): ToolChange | null {
  if (name !== 'Edit' && name !== 'MultiEdit' && name !== 'Write') return null;
  if (!input || typeof input !== 'object') return null;
  const hit = toolChangeCache.get(input);
  if (hit !== undefined) return hit;
  const result = buildToolChange(name, input as Record<string, unknown>);
  toolChangeCache.set(input, result);
  return result;
}

function buildToolChange(name: string, inp: Record<string, unknown>): ToolChange | null {
  const filePath = typeof inp.file_path === 'string' ? inp.file_path : null;
  if (!filePath) return null;
  let hunks: DiffHunk[];
  let exactLines = false;
  let created = false;
  if (name === 'Edit' && typeof inp.old_string === 'string' && typeof inp.new_string === 'string') {
    hunks = editHunks(inp.old_string, inp.new_string, '');
  } else if (name === 'MultiEdit' && Array.isArray(inp.edits)) {
    const edits = inp.edits.filter(
      (e): e is { old_string: string; new_string: string } =>
        !!e && typeof e.old_string === 'string' && typeof e.new_string === 'string',
    );
    hunks = edits.flatMap((e, i) =>
      editHunks(e.old_string, e.new_string, edits.length > 1 ? `edit ${i + 1} of ${edits.length}` : ''),
    );
  } else if (name === 'Write' && typeof inp.content === 'string') {
    // Write carries only the new content: the whole file reads as additions
    const lines = snippetLines(inp.content);
    if (lines.length > 1 && lines[lines.length - 1] === '') lines.pop();
    hunks = lines.length === 0 ? [] : [{ header: '', lines: lines.map((text, i): DiffLine => ({ kind: 'add', text, oldNo: null, newNo: i + 1 })) }];
    exactLines = true;
    created = true;
  } else {
    return null;
  }
  let added = 0;
  let removed = 0;
  for (const h of hunks) {
    for (const l of h.lines) {
      if (l.kind === 'add') added++;
      else if (l.kind === 'del') removed++;
    }
  }
  const file: DiffFile = { oldPath: created ? null : filePath, newPath: filePath, meta: [], binary: false, hunks, added, removed };
  return { file, added, removed, exactLines };
}

/**
 * old_string → new_string as hunks (3 lines of context). Both sides get a
 * trailing newline so a mid-file snippet does not report "No newline at end of
 * file"; a diff that would take too long falls back to all-out, all-in.
 */
function editHunks(oldStr: string, newStr: string, label: string): DiffHunk[] {
  // …but an empty side stays empty: '' is no lines, not one blank line removed or added
  const side = (text: string) => (text === '' ? '' : text + '\n');
  const patch = structuredPatch('', '', side(oldStr), side(newStr), undefined, undefined, { context: 3, timeout: 150 });
  if (!patch) {
    const del = snippetLines(oldStr).map((text, i): DiffLine => ({ kind: 'del', text, oldNo: i + 1, newNo: null }));
    const add = snippetLines(newStr).map((text, i): DiffLine => ({ kind: 'add', text, oldNo: null, newNo: i + 1 }));
    return [{ header: label, lines: [...del, ...add] }];
  }
  return patch.hunks.map((h, i) => {
    let o = h.oldStart;
    let n = h.newStart;
    const lines: DiffLine[] = [];
    for (const raw of h.lines) {
      const mark = raw[0];
      const text = raw.slice(1);
      if (mark === '+') lines.push({ kind: 'add', text, oldNo: null, newNo: n++ });
      else if (mark === '-') lines.push({ kind: 'del', text, oldNo: o++, newNo: null });
      else if (mark === '\\') lines.push({ kind: 'note', text: text.trim(), oldNo: null, newNo: null });
      else lines.push({ kind: 'ctx', text, oldNo: o++, newNo: n++ });
    }
    return { header: i === 0 ? label : '⋯', lines };
  });
}

/** The lines of a snippet; the empty string has none. */
function snippetLines(text: string): string[] {
  return text === '' ? [] : text.split('\n');
}

/** Questions and the answers that went back with them, for the collapsed card. */
function askedSummary(input: unknown): { headers: string[]; rows: { question: string; answer: string }[] } | null {
  const questions = (input as { questions?: unknown } | null)?.questions;
  if (!Array.isArray(questions)) return null;
  const answers = ((input as { answers?: unknown } | null)?.answers ?? {}) as Record<string, string>;
  const rows = questions
    .filter((q): q is { question: string; header?: string } => !!q && typeof q.question === 'string')
    .map((q) => ({ question: q.question, answer: answers[q.question] ?? '' }));
  if (!rows.length) return null;
  return {
    headers: questions.map((q, i) => (q as { header?: string }).header || `Question ${i + 1}`),
    rows,
  };
}

function HarnessNote({ text }: { text: string }) {
  const [open, setOpen] = useState(false);
  const label = text.match(/<([a-z-]+)/)?.[1] ?? 'system';
  return (
    <div className={cn('my-1 text-[12px]', ENTER)}>
      <button
        onClick={() => setOpen(!open)}
        className="inline-flex items-center gap-1 rounded-md border border-border bg-secondary/50 px-2 py-0.5 text-muted-foreground/80 hover:text-foreground"
      >
        <CollapseCaret open={open} />
        <GearSix size={12} />
        {label}
      </button>
      {open && (
        <pre className="mono mt-1 max-h-48 overflow-y-auto border-l-2 border-border pl-3 text-[11px] whitespace-pre-wrap text-muted-foreground">
          {text.length > 4000 ? text.slice(0, 4000) + '…' : text}
        </pre>
      )}
    </div>
  );
}

function Thinking({ text }: { text: string }) {
  const [open, setOpen] = useState(false);
  return (
    <div className={cn('my-1 text-[13px]', ENTER)}>
      <button
        onClick={() => setOpen(!open)}
        className="serif inline-flex items-center gap-1 text-muted-foreground italic hover:text-foreground"
      >
        <CollapseCaret open={open} />
        thought for a moment
      </button>
      {open && (
        <div className="serif mt-1 border-l-2 border-border pl-4 whitespace-pre-wrap text-muted-foreground">{text}</div>
      )}
    </div>
  );
}

export default memo(function Message({ item }: { item: ChatItem }) {
  switch (item.kind) {
    case 'user':
      return (
        <div className={cn('my-2.5 flex flex-col items-end gap-1', ENTER)}>
          {/* M5: 85% of an ultrawide column is a stringy ribbon — cap at a readable measure */}
          <div className="max-w-prose rounded-2xl rounded-br-md border border-primary/25 bg-linear-to-br from-primary/20 to-highlight/10 px-4 py-2 text-[14px] whitespace-pre-wrap [overflow-wrap:anywhere] text-foreground shadow-sm">
            {item.text}
          </div>
          {/* CP2: sent mid-turn — it is waiting, not being worked on */}
          {item.queued && (
            <Badge variant="secondary" className="px-1.5 py-0 text-[10px] font-normal text-muted-foreground">
              queued
            </Badge>
          )}
        </div>
      );
    case 'text':
      return (
        <div className={ENTER}>
          <Markdown text={item.text} />
        </div>
      );
    case 'thinking':
      return <Thinking text={item.text} />;
    case 'tool_use':
      return <ToolCard item={item} />;
    case 'info':
      return <div className={cn('my-2 text-center text-xs text-muted-foreground', ENTER)}>{item.text}</div>;
    case 'harness':
      return <HarnessNote text={item.text} />;
  }
});
