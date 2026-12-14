import { useMemo, useState } from 'react';
import { FileText } from '@phosphor-icons/react';
import { cn } from '@/lib/utils';

/*
 * Unified diffs, read the way a reviewer reads them: a file header, hunks, the
 * old and new line numbers in a gutter that stays put while long lines scroll
 * sideways, and adds/removals tinted with the theme's own tokens (primary for
 * additions, destructive for removals) so every palette, light or dark, gets a
 * diff that matches it.
 *
 * `parseUnifiedDiff` understands what `git diff` prints (including renames,
 * binary markers, `\ No newline at end of file` and `diff --cc` conflict hunks)
 * and the jsdiff/`diff -u` shape (`Index:` banners, timestamped `---` lines).
 */

export type DiffLineKind = 'add' | 'del' | 'ctx' | 'note';

export interface DiffLine {
  kind: DiffLineKind;
  /** the line without its +/-/space marker */
  text: string;
  oldNo: number | null;
  newNo: number | null;
}

export interface DiffHunk {
  /** shown as a separator row; '' draws none */
  header: string;
  lines: DiffLine[];
}

export interface DiffFile {
  /** null for an added file */
  oldPath: string | null;
  /** null for a deleted file */
  newPath: string | null;
  /** extended header lines: modes, `index …`, `similarity index`, … */
  meta: string[];
  binary: boolean;
  hunks: DiffHunk[];
  added: number;
  removed: number;
  /** the change flips the file's line endings — removed and added lines can then look identical */
  eol?: 'CRLF → LF' | 'LF → CRLF';
}

const PLAIN_HUNK_RE = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@ ?(.*)$/;
const COMBINED_HUNK_RE = /^(@{3,}) (.+?) \1 ?(.*)$/;

/** Git C-quotes odd paths (`"tab\there"`, octal bytes); undo that. */
function unquote(s: string): string {
  if (!(s.length >= 2 && s.startsWith('"') && s.endsWith('"'))) return s;
  const bytes: number[] = [];
  const body = s.slice(1, -1);
  const esc: Record<string, number> = { n: 10, t: 9, r: 13, '"': 34, '\\': 92, a: 7, b: 8, f: 12, v: 11 };
  for (let i = 0; i < body.length; i++) {
    const c = body[i];
    if (c === '\\' && i + 1 < body.length) {
      const oct = body.slice(i + 1, i + 4);
      if (/^[0-7]{3}$/.test(oct)) {
        bytes.push(parseInt(oct, 8));
        i += 3;
        continue;
      }
      const e = esc[body[i + 1]];
      if (e !== undefined) {
        bytes.push(e);
        i += 1;
        continue;
      }
    }
    bytes.push(...new TextEncoder().encode(c));
  }
  return new TextDecoder().decode(new Uint8Array(bytes));
}

function headerPath(raw: string, gitPrefixes: boolean): string | null {
  // `--- name\t2024-01-01 …` (diff -u, jsdiff) carries a tab-separated label
  const tab = raw.indexOf('\t');
  const p = unquote(tab >= 0 ? raw.slice(0, tab) : raw);
  if (p === '/dev/null') return null;
  return gitPrefixes && /^[ab]\//.test(p) ? p.slice(2) : p;
}

/**
 * The two paths of a `diff --git a/… b/…` line. Git quotes each side on its own when it
 * has special characters, and an unquoted path may itself contain ` b/` — so the usual
 * case (both sides the same path) is read by length, not by searching for the separator.
 */
function gitHeaderPaths(rest: string): [string, string] | null {
  const strip = (p: string, side: 'a' | 'b') => (p.startsWith(side + '/') ? p.slice(2) : p);
  let first: string;
  let second: string;
  if (rest.startsWith('"')) {
    // the closing quote is the first one not behind a backslash
    let end = 1;
    while (end < rest.length && rest[end] !== '"') end += rest[end] === '\\' ? 2 : 1;
    if (end >= rest.length || rest[end + 1] !== ' ') return null;
    first = rest.slice(0, end + 1);
    second = rest.slice(end + 2);
  } else {
    const half = (rest.length - 1) / 2;
    if (Number.isInteger(half) && rest[half] === ' ' && rest.slice(2, half) === rest.slice(half + 3)) {
      first = rest.slice(0, half);
      second = rest.slice(half + 1);
    } else {
      // a rename: the `rename from/to` lines that follow give the exact paths
      const quoted = rest.indexOf(' "b/');
      const cut = quoted >= 0 ? quoted : rest.indexOf(' b/');
      if (cut < 0) return null;
      first = rest.slice(0, cut);
      second = rest.slice(cut + 1);
    }
  }
  return [strip(unquote(first), 'a'), strip(unquote(second), 'b')];
}

function emptyFile(): DiffFile {
  return { oldPath: null, newPath: null, meta: [], binary: false, hunks: [], added: 0, removed: 0 };
}

/** Parse unified diff text (one or many files). Unknown lines are kept as file meta, never thrown on. */
export function parseUnifiedDiff(text: string): DiffFile[] {
  const files: DiffFile[] = [];
  let file: DiffFile | null = null;
  let hunk: DiffHunk | null = null;
  let gitPrefixes = false;
  /** a plain hunk ends when both counts run out — so a removed `-- x` line is never read as a `--- ` header */
  let oldLeft = 0;
  let newLeft = 0;
  let oldNo = 0;
  let newNo = 0;
  /** parents in a `diff --cc` hunk (0 = plain diff) */
  let combined = 0;
  /** a `---` was seen for the current file and its `+++` has not come yet */
  let sawOldHeader = false;

  /** removed / added lines of the current file, by whether they ended in a carriage return */
  let eol = { delCr: 0, delLf: 0, addCr: 0, addLf: 0 };
  let cr = false;
  const settleEol = (f: DiffFile | null): void => {
    if (!f) return;
    if (eol.delCr > 0 && eol.addCr === 0 && eol.addLf > 0) f.eol = 'CRLF → LF';
    else if (eol.delLf > 0 && eol.delCr === 0 && eol.addCr > 0 && eol.addLf === 0) f.eol = 'LF → CRLF';
  };
  const begin = (): DiffFile => {
    settleEol(file);
    eol = { delCr: 0, delLf: 0, addCr: 0, addLf: 0 };
    const f = emptyFile();
    files.push(f);
    oldLeft = newLeft = 0;
    combined = 0;
    sawOldHeader = false;
    return f;
  };
  const push = (h: DiffHunk, l: DiffLine): void => {
    h.lines.push(l);
    if (l.kind === 'add') cr ? eol.addCr++ : eol.addLf++;
    else if (l.kind === 'del') cr ? eol.delCr++ : eol.delLf++;
  };

  const lines = text.split('\n');
  if (lines.length && lines[lines.length - 1] === '') lines.pop();

  for (const raw of lines) {
    cr = raw.endsWith('\r');
    const line = cr ? raw.slice(0, -1) : raw;

    // ── inside a hunk ──
    if (hunk && file && combined > 0) {
      const marks = line.slice(0, combined);
      if (line.length >= combined && /^[ +-]+$/.test(marks)) {
        const body = line.slice(combined);
        if (marks.includes('+')) {
          push(hunk, { kind: 'add', text: body, oldNo: null, newNo: newNo++ });
          file.added++;
        } else if (marks.includes('-')) {
          push(hunk, { kind: 'del', text: body, oldNo: null, newNo: null });
          file.removed++;
        } else {
          push(hunk, { kind: 'ctx', text: body, oldNo: null, newNo: newNo++ });
        }
        continue;
      }
      if (line.startsWith('\\')) {
        push(hunk, { kind: 'note', text: line.slice(1).trim(), oldNo: null, newNo: null });
        continue;
      }
      hunk = null;
      combined = 0;
    } else if (hunk && file && (oldLeft > 0 || newLeft > 0)) {
      const c = line[0];
      const body = line.slice(1);
      if (c === '+') {
        push(hunk, { kind: 'add', text: body, oldNo: null, newNo: newNo++ });
        newLeft--;
        file.added++;
        continue;
      }
      if (c === '-') {
        push(hunk, { kind: 'del', text: body, oldNo: oldNo++, newNo: null });
        oldLeft--;
        file.removed++;
        continue;
      }
      if (c === ' ' || line === '') {
        push(hunk, { kind: 'ctx', text: body, oldNo: oldNo++, newNo: newNo++ });
        oldLeft--;
        newLeft--;
        continue;
      }
      if (c === '\\') {
        push(hunk, { kind: 'note', text: line.slice(1).trim(), oldNo: null, newNo: null });
        continue;
      }
      // malformed: the counts lied — read it as a header instead
      hunk = null;
    } else if (hunk && line.startsWith('\\')) {
      // `\ No newline at end of file` after the hunk's last counted line
      push(hunk, { kind: 'note', text: line.slice(1).trim(), oldNo: null, newNo: null });
      continue;
    }

    // ── headers ──
    if (line.startsWith('diff --git ')) {
      file = begin();
      hunk = null;
      gitPrefixes = true;
      // fallback paths for a diff with no ---/+++ (binary, mode-only, pure rename)
      const paths = gitHeaderPaths(line.slice('diff --git '.length));
      if (paths) [file.oldPath, file.newPath] = paths;
      continue;
    }
    if (line.startsWith('diff --cc ') || line.startsWith('diff --combined ')) {
      file = begin();
      hunk = null;
      file.oldPath = file.newPath = unquote(line.replace(/^diff --(cc|combined) /, ''));
      continue;
    }
    if (line.startsWith('--- ')) {
      // a `---` after hunks (or after another `---`) starts the next file of a plain multi-file patch
      if (!file || file.hunks.length > 0 || sawOldHeader) file = begin();
      hunk = null;
      file.oldPath = headerPath(line.slice(4), gitPrefixes);
      sawOldHeader = true;
      continue;
    }
    if (line.startsWith('+++ ')) {
      if (!file) file = begin();
      file.newPath = headerPath(line.slice(4), gitPrefixes);
      sawOldHeader = false;
      continue;
    }
    const plain = line.match(PLAIN_HUNK_RE);
    if (plain) {
      if (!file) file = begin();
      oldNo = Number(plain[1]);
      oldLeft = plain[2] === undefined ? 1 : Number(plain[2]);
      newNo = Number(plain[3]);
      newLeft = plain[4] === undefined ? 1 : Number(plain[4]);
      combined = 0;
      sawOldHeader = false;
      hunk = { header: line, lines: [] };
      file.hunks.push(hunk);
      continue;
    }
    const comb = line.match(COMBINED_HUNK_RE);
    if (comb) {
      if (!file) file = begin();
      combined = comb[1].length - 1;
      const nm = (comb[2].split(' ').pop() ?? '').match(/^\+(\d+)/);
      newNo = nm ? Number(nm[1]) : 1;
      sawOldHeader = false;
      hunk = { header: line, lines: [] };
      file.hunks.push(hunk);
      continue;
    }
    if (/^Binary files .* differ$/.test(line) || line === 'GIT binary patch') {
      if (!file) file = begin();
      file.binary = true;
      continue;
    }
    if (line.startsWith('Index: ') || /^=+$/.test(line)) continue;
    if (!file) continue;
    const ren = line.match(/^(rename|copy) (from|to) (.+)$/);
    if (ren) {
      if (ren[2] === 'from') file.oldPath = unquote(ren[3]);
      else file.newPath = unquote(ren[3]);
    }
    if (line.startsWith('new file mode')) file.oldPath = null;
    if (line.startsWith('deleted file mode')) file.newPath = null;
    file.meta.push(line);
  }
  settleEol(file);
  return files;
}

export function diffTotals(files: DiffFile[]): { added: number; removed: number } {
  return files.reduce((t, f) => ({ added: t.added + f.added, removed: t.removed + f.removed }), { added: 0, removed: 0 });
}

/** The first line worth jumping to: the first added line, else the first hunk's first new-side line. */
export function firstChangedLine(files: DiffFile[]): number | null {
  for (const f of files) {
    for (const h of f.hunks) for (const l of h.lines) if (l.kind === 'add' && l.newNo) return l.newNo;
  }
  for (const f of files) {
    for (const h of f.hunks) for (const l of h.lines) if (l.newNo) return l.newNo;
  }
  return null;
}

/** `+12 −3`, in the diff's own colours. */
export function DiffStat({ added, removed, className }: { added: number; removed: number; className?: string }) {
  return (
    <span className={cn('mono shrink-0 text-[11px] tabular-nums', className)} aria-label={`${added} added, ${removed} removed`}>
      <span className="text-primary">+{added}</span> <span className="text-destructive">−{removed}</span>
    </span>
  );
}

function fileLabel(f: DiffFile): string {
  if (f.oldPath && f.newPath && f.oldPath !== f.newPath) return `${f.oldPath} → ${f.newPath}`;
  return f.newPath ?? f.oldPath ?? '(unknown file)';
}

/** What to say about a file that has no hunks to draw. */
function noHunksText(f: DiffFile): string {
  if (f.binary) return 'Binary file — no text diff to show.';
  if (f.oldPath && f.newPath && f.oldPath !== f.newPath) return 'Renamed without content changes.';
  if (f.meta.some((m) => m.startsWith('old mode') || m.startsWith('new mode'))) return 'File mode changed; no content changes.';
  if (f.oldPath === null) return 'New empty file.';
  if (f.newPath === null) return 'Deleted empty file.';
  return 'No content changes.';
}

const ROW_TINT: Record<DiffLineKind, string> = {
  add: 'bg-primary/10',
  del: 'bg-destructive/10',
  ctx: '',
  note: '',
};
const GUTTER_TINT: Record<DiffLineKind, string> = {
  add: 'bg-primary/15',
  del: 'bg-destructive/15',
  ctx: '',
  note: '',
};
const SIGN: Record<DiffLineKind, string> = { add: '+', del: '−', ctx: ' ', note: ' ' };

export interface DiffViewProps {
  /** unified diff text, or files already parsed/built */
  diff: string | DiffFile[];
  /** a new-side line number was clicked */
  onOpenLine?: (line: number, file: DiffFile) => void;
  /** the file name in a file header was clicked */
  onOpenFile?: (file: DiffFile) => void;
  /** per-file header with path and +N −M (default true) */
  showFileHeader?: boolean;
  /** draw the old/new line-number gutter (default true) — off when the numbers are not real file lines */
  lineNumbers?: boolean;
  /** lines rendered before a "Show all" button (default 2000) */
  maxLines?: number;
  /** shown when there is nothing at all to draw */
  emptyText?: string;
  className?: string;
}

export default function DiffView({
  diff,
  onOpenLine,
  onOpenFile,
  showFileHeader = true,
  lineNumbers = true,
  maxLines = 2000,
  emptyText = 'No changes.',
  className,
}: DiffViewProps) {
  const files = useMemo(() => (typeof diff === 'string' ? parseUnifiedDiff(diff) : diff), [diff]);
  const [showAll, setShowAll] = useState(false);
  const total = useMemo(() => files.reduce((n, f) => n + f.hunks.reduce((m, h) => m + h.lines.length, 0), 0), [files]);
  const limit = showAll ? Infinity : maxLines;

  if (files.length === 0) {
    return <div className={cn('px-3 py-6 text-center text-sm text-muted-foreground', className)}>{emptyText}</div>;
  }

  let budget = limit;
  return (
    <div className={cn('space-y-3', className)}>
      {files.map((f, fi) => {
        const width = Math.max(
          2,
          String(
            f.hunks.reduce((m, h) => h.lines.reduce((n, l) => Math.max(n, l.oldNo ?? 0, l.newNo ?? 0), m), 0),
          ).length,
        );
        const out = (
          <div key={fi} className="overflow-hidden rounded-lg border border-border bg-card">
            {showFileHeader && (
              <div className="flex min-w-0 items-center gap-2 border-b border-border bg-secondary/40 px-3 py-1.5 text-[12px]">
                <FileText size={14} className="shrink-0 text-muted-foreground" aria-hidden />
                {onOpenFile && (f.newPath ?? f.oldPath) ? (
                  <button
                    type="button"
                    onClick={() => onOpenFile(f)}
                    title="Open this file"
                    className="mono min-w-0 truncate text-left text-foreground underline-offset-2 hover:text-accent-foreground hover:underline"
                  >
                    {fileLabel(f)}
                  </button>
                ) : (
                  <span className="mono min-w-0 truncate text-foreground">{fileLabel(f)}</span>
                )}
                <DiffStat added={f.added} removed={f.removed} className="ml-auto" />
              </div>
            )}
            {f.eol && (
              <div className="border-b border-border px-3 py-1 text-[11px] text-muted-foreground">
                Line endings changed ({f.eol}) — lines that look the same differ only in how they end.
              </div>
            )}
            {f.hunks.length === 0 ? (
              <div className="px-3 py-3 text-[12px] text-muted-foreground">{noHunksText(f)}</div>
            ) : budget <= 0 ? null : (
              <div className="overflow-x-auto overscroll-x-contain">
                <table className="mono w-max min-w-full border-collapse text-[12.5px] leading-[1.5]">
                  <tbody>
                    {f.hunks.map((h, hi) => {
                      if (budget <= 0) return null;
                      const rows = h.lines.slice(0, budget);
                      budget -= rows.length;
                      return (
                        <HunkRows
                          key={hi}
                          hunk={h}
                          rows={rows}
                          file={f}
                          width={width}
                          lineNumbers={lineNumbers}
                          onOpenLine={onOpenLine}
                        />
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        );
        return out;
      })}
      {total > limit && (
        <div className="flex items-center justify-center gap-2 py-1 text-[12px] text-muted-foreground">
          Showing {limit.toLocaleString()} of {total.toLocaleString()} lines
          <button
            type="button"
            onClick={() => setShowAll(true)}
            className="rounded-md border border-border px-2 py-0.5 text-foreground hover:bg-accent hover:text-accent-foreground"
          >
            Show all
          </button>
        </div>
      )}
    </div>
  );
}

function HunkRows({
  hunk,
  rows,
  file,
  width,
  lineNumbers,
  onOpenLine,
}: {
  hunk: DiffHunk;
  rows: DiffLine[];
  file: DiffFile;
  width: number;
  lineNumbers: boolean;
  onOpenLine?: (line: number, file: DiffFile) => void;
}) {
  const numW = { minWidth: `${width + 1}ch` };
  return (
    <>
      {hunk.header && (
        <tr>
          <td colSpan={lineNumbers ? 3 : 2} className="bg-accent/40 px-3 py-0.5 whitespace-pre text-muted-foreground">
            {hunk.header}
          </td>
        </tr>
      )}
      {rows.map((l, i) =>
        l.kind === 'note' ? (
          <tr key={i}>
            {lineNumbers && <td className="sticky left-0 bg-card" />}
            <td />
            <td className="px-1 text-[11px] text-muted-foreground italic">{l.text}</td>
          </tr>
        ) : (
          <tr key={i} className={ROW_TINT[l.kind]}>
            {lineNumbers && (
              // opaque cell + tinted layer: the gutter stays readable while lines scroll under it
              <td className="sticky left-0 z-[1] bg-card p-0 align-top select-none">
                <div className={cn('flex border-r border-border text-right text-muted-foreground/70', GUTTER_TINT[l.kind])}>
                  <span className="px-1.5" style={numW}>
                    {l.oldNo ?? ''}
                  </span>
                  {l.newNo !== null && onOpenLine ? (
                    <button
                      type="button"
                      onClick={() => onOpenLine(l.newNo as number, file)}
                      title={`Open at line ${l.newNo}`}
                      className="px-1.5 text-right underline-offset-2 hover:text-accent-foreground hover:underline"
                      style={numW}
                    >
                      {l.newNo}
                    </button>
                  ) : (
                    <span className="px-1.5" style={numW}>
                      {l.newNo ?? ''}
                    </span>
                  )}
                </div>
              </td>
            )}
            <td
              aria-hidden
              className={cn(
                'w-4 pl-2 align-top select-none',
                l.kind === 'add' ? 'text-primary' : l.kind === 'del' ? 'text-destructive' : 'text-muted-foreground',
              )}
            >
              {SIGN[l.kind]}
            </td>
            <td className="pr-4 align-top whitespace-pre text-foreground">
              {l.text || ' '}
            </td>
          </tr>
        ),
      )}
    </>
  );
}
