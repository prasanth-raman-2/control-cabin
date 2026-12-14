import { useEffect, useImperativeHandle, useLayoutEffect, useRef, useState, type Ref } from 'react';
import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands';
import {
  bracketMatching,
  foldGutter,
  foldKeymap,
  indentOnInput,
  LanguageDescription,
  syntaxHighlighting,
} from '@codemirror/language';
import { languages } from '@codemirror/language-data';
import {
  closeSearchPanel,
  highlightSelectionMatches,
  openSearchPanel,
  search,
  searchKeymap,
  searchPanelOpen,
} from '@codemirror/search';
import { Annotation, Compartment, EditorState, StateEffect, StateField, Transaction, type Extension } from '@codemirror/state';
import {
  Decoration,
  drawSelection,
  dropCursor,
  EditorView,
  highlightActiveLine,
  highlightActiveLineGutter,
  highlightSpecialChars,
  keymap,
  lineNumbers,
  type DecorationSet,
} from '@codemirror/view';
import { tagHighlighter, tags as t } from '@lezer/highlight';
import { cn } from '@/lib/utils';

/**
 * The file panel's code viewer/editor — CodeMirror 6 behind a small React
 * surface. Loaded lazily by FilePanel (CodeMirror never lands in the main
 * chunk), and every language is a further lazy chunk via
 * `@codemirror/language-data`.
 *
 * Colours: syntax tokens get highlight.js class names (`hljs-keyword`, …), so
 * the github / github-dark sheet that CodeTheme already swaps per theme paints
 * them — no colour literal lives here. The editor chrome reads the app's HSL
 * tokens directly.
 */

export interface CodeEditorHandle {
  /** open the find panel, or close it when it is already open */
  toggleSearch(): void;
  openSearch(): void;
  /** close the find panel; true when one was open (so a dialog can keep Escape for it) */
  closeSearch(): boolean;
  focus(): void;
}

export interface CodeEditorProps {
  value: string;
  /** user edits only — a `value` pushed in from outside never echoes back */
  onChange?: (value: string) => void;
  /** drives language detection; a new path starts a fresh document + undo history */
  path: string;
  readOnly: boolean;
  /** Mod-s */
  onSave?: () => void;
  /** 1-based line; a new `nonce` jumps again even to the same line */
  gotoLine?: { line: number; nonce: number } | null;
  wrap?: boolean;
  /** reports the find panel opening/closing, so a toolbar button can show it */
  onSearchOpenChange?: (open: boolean) => void;
  className?: string;
  ref?: Ref<CodeEditorHandle>;
}

/* ── syntax colours: lezer tags → highlight.js classes ───────────────────────
   Checked against highlight.js/styles/github.css + github-dark.css. Classes
   those sheets deliberately leave uncoloured (`hljs-punctuation`,
   `hljs-property`, `hljs-link`) are used on purpose to keep a token plain. A
   more specific tag wins over its parent (tagHighlighter walks each tag's
   ancestry), so e.g. `function(variableName)` is a title even though plain
   `variableName` is not coloured at all. */
const hljsHighlighter = tagHighlighter([
  {
    tag: [t.keyword, t.controlKeyword, t.definitionKeyword, t.moduleKeyword, t.operatorKeyword, t.modifier],
    class: 'hljs-keyword',
  },
  { tag: t.self, class: 'hljs-variable language_' },
  { tag: [t.string, t.docString, t.character, t.attributeValue, t.special(t.string), t.escape], class: 'hljs-string' },
  { tag: t.regexp, class: 'hljs-regexp' },
  { tag: [t.number, t.integer, t.float, t.unit, t.color], class: 'hljs-number' },
  { tag: [t.bool, t.null, t.atom, t.literal], class: 'hljs-literal' },
  { tag: [t.comment, t.lineComment, t.blockComment, t.docComment], class: 'hljs-comment' },
  {
    tag: [t.function(t.variableName), t.function(t.propertyName), t.function(t.definition(t.variableName))],
    class: 'hljs-title function_',
  },
  { tag: [t.className, t.definition(t.className), t.definition(t.typeName)], class: 'hljs-title class_' },
  { tag: t.typeName, class: 'hljs-type' },
  { tag: [t.standard(t.variableName), t.standard(t.name), t.special(t.variableName), t.macroName], class: 'hljs-built_in' },
  { tag: t.definition(t.variableName), class: 'hljs-variable' },
  { tag: [t.propertyName, t.attributeName], class: 'hljs-attr' },
  { tag: t.tagName, class: 'hljs-name' },
  { tag: t.labelName, class: 'hljs-symbol' },
  { tag: t.operator, class: 'hljs-operator' },
  { tag: [t.derefOperator, t.punctuation], class: 'hljs-punctuation' },
  { tag: [t.meta, t.documentMeta, t.annotation, t.processingInstruction, t.contentSeparator, t.changed], class: 'hljs-meta' },
  { tag: t.heading, class: 'hljs-section' },
  { tag: t.emphasis, class: 'hljs-emphasis' },
  { tag: t.strong, class: 'hljs-strong' },
  { tag: t.link, class: 'hljs-string' },
  { tag: t.url, class: 'hljs-link' },
  { tag: t.list, class: 'hljs-bullet' },
  { tag: t.quote, class: 'hljs-quote' },
  { tag: t.monospace, class: 'hljs-code' },
  { tag: t.inserted, class: 'hljs-addition' },
  { tag: t.deleted, class: 'hljs-deletion' },
]);

/* ── editor chrome: app tokens only ─────────────────────────────────────────
   Font size is NOT set here — it inherits from the wrapper div, so the panel
   can bump it to 16px while editing on a phone (anything smaller makes iOS
   zoom in on focus). Gutters and panels are opaque so horizontally scrolled
   code never shows through the line numbers. */
const chrome = EditorView.theme({
  '&': {
    height: '100%',
    color: 'hsl(var(--foreground))',
    backgroundColor: 'transparent',
  },
  '&.cm-focused': { outline: 'none' },
  '.cm-scroller': {
    fontFamily: 'var(--font-mono)',
    lineHeight: '1.6',
    overscrollBehavior: 'contain',
  },
  '.cm-content': { caretColor: 'hsl(var(--foreground))', padding: '6px 0 24px' },
  '.cm-line': { padding: '0 12px 0 8px' },
  '.cm-cursor, .cm-dropCursor': { borderLeft: '1.5px solid hsl(var(--foreground))' },
  '.cm-selectionBackground': { background: 'hsl(var(--ring) / 0.16)' },
  '&.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground': {
    background: 'hsl(var(--ring) / 0.3)',
  },
  // the active line only shows while the editor has focus — a viewer that
  // nobody has clicked into should not have line 1 permanently lit
  '.cm-activeLine': { backgroundColor: 'transparent' },
  '&.cm-focused .cm-activeLine': { backgroundColor: 'hsl(var(--accent) / 0.45)' },
  '.cm-gutters': {
    backgroundColor: 'hsl(var(--card))',
    color: 'hsl(var(--muted-foreground) / 0.75)',
    border: '0 solid hsl(var(--border))',
  },
  '.cm-gutters.cm-gutters-before': { borderRightWidth: '1px' },
  '.cm-gutters.cm-gutters-after': { borderLeftWidth: '1px' },
  '.cm-lineNumbers .cm-gutterElement': { padding: '0 4px 0 10px', minWidth: '28px' },
  '.cm-activeLineGutter': { backgroundColor: 'transparent' },
  '&.cm-focused .cm-activeLineGutter': {
    backgroundColor: 'hsl(var(--accent) / 0.45)',
    color: 'hsl(var(--foreground))',
  },
  '.cm-foldGutter .cm-gutterElement': { display: 'flex', alignItems: 'flex-start', justifyContent: 'center' },
  '.cm-fold-marker': {
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    width: '16px',
    height: '1.6em',
    cursor: 'pointer',
    color: 'hsl(var(--muted-foreground) / 0.7)',
  },
  '.cm-fold-marker:hover': { color: 'hsl(var(--foreground))' },
  '.cm-fold-marker svg': {
    width: '10px',
    height: '10px',
    transition: 'transform var(--motion-fast) var(--motion-ease)',
  },
  '.cm-fold-marker[data-open="false"] svg': { transform: 'rotate(-90deg)' },
  '.cm-foldPlaceholder': {
    backgroundColor: 'hsl(var(--secondary))',
    border: '1px solid hsl(var(--border))',
    color: 'hsl(var(--muted-foreground))',
    borderRadius: 'calc(var(--radius) - 2px)',
    padding: '0 4px',
    margin: '0 2px',
  },
  '&.cm-focused .cm-matchingBracket': {
    backgroundColor: 'hsl(var(--ring) / 0.22)',
    outline: '1px solid hsl(var(--ring) / 0.55)',
  },
  '&.cm-focused .cm-nonmatchingBracket': { backgroundColor: 'hsl(var(--destructive) / 0.25)' },
  '.cm-selectionMatch': { backgroundColor: 'hsl(var(--highlight) / 0.14)' },
  '.cm-searchMatch': {
    backgroundColor: 'hsl(var(--highlight) / 0.22)',
    outline: '1px solid hsl(var(--highlight) / 0.45)',
    borderRadius: '2px',
  },
  '.cm-searchMatch-selected': { backgroundColor: 'hsl(var(--highlight) / 0.5)' },
  '.cm-specialChar': { color: 'hsl(var(--destructive))' },

  /* "Open at line N": the line is marked, holds for a moment, then fades.
     A ::before layer so only `opacity` animates (D1), and the fade is the
     slow motion token rather than the 2s hold. */
  '.cm-flash-line': { position: 'relative' },
  '.cm-flash-line::before': {
    content: '""',
    position: 'absolute',
    inset: '0',
    zIndex: '-1',
    pointerEvents: 'none',
    backgroundColor: 'hsl(var(--highlight) / 0.18)',
    boxShadow: 'inset 2px 0 0 hsl(var(--highlight))',
    transition: 'opacity var(--motion-slow) var(--motion-ease)',
  },
  '.cm-flash-out::before': { opacity: '0' },

  /* find / replace panel (and the Mod-Alt-g go-to-line dialog) */
  '.cm-panels': { backgroundColor: 'hsl(var(--card))', color: 'hsl(var(--foreground))' },
  '.cm-panels-top': { borderBottom: '1px solid hsl(var(--border))' },
  '.cm-panels-bottom': { borderTop: '1px solid hsl(var(--border))' },
  '.cm-panel.cm-search, .cm-dialog': {
    padding: '6px 32px 6px 8px',
    fontFamily: 'var(--font-sans)',
    fontSize: '12px',
  },
  '.cm-panel.cm-search label, .cm-dialog label': {
    display: 'inline-flex',
    alignItems: 'center',
    gap: '4px',
    fontSize: '12px',
    color: 'hsl(var(--muted-foreground))',
  },
  '.cm-panel.cm-search input[type=checkbox]': { accentColor: 'hsl(var(--primary))' },
  '.cm-panel.cm-search [name=close], .cm-dialog-close': {
    top: '4px',
    right: '6px',
    padding: '2px 6px',
    fontSize: '16px',
    lineHeight: '1',
    color: 'hsl(var(--muted-foreground))',
    borderRadius: 'calc(var(--radius) - 2px)',
    cursor: 'pointer',
  },
  '.cm-panel.cm-search [name=close]:hover, .cm-dialog-close:hover': {
    color: 'hsl(var(--foreground))',
    backgroundColor: 'hsl(var(--accent))',
  },
  // .cm-textfield stays at single-class specificity on purpose: index.css's
  // 16px-under-md rule for inputs must still beat it on a phone
  '.cm-textfield': {
    backgroundColor: 'hsl(var(--background))',
    border: '1px solid hsl(var(--input))',
    borderRadius: 'calc(var(--radius) - 2px)',
    color: 'hsl(var(--foreground))',
    fontFamily: 'var(--font-mono)',
    fontSize: '12px',
    padding: '3px 8px',
  },
  '.cm-button': {
    backgroundImage: 'none',
    backgroundColor: 'hsl(var(--secondary))',
    border: '1px solid hsl(var(--border))',
    borderRadius: 'calc(var(--radius) - 2px)',
    color: 'hsl(var(--secondary-foreground))',
    fontSize: '12px',
    padding: '3px 10px',
    cursor: 'pointer',
    '&:hover': { backgroundColor: 'hsl(var(--accent))', color: 'hsl(var(--accent-foreground))' },
    '&:active': { backgroundImage: 'none', backgroundColor: 'hsl(var(--accent))' },
  },
  // §14: no pixel-precise pointer on a phone/iPad — give the panel real targets
  '@media (pointer: coarse)': {
    '.cm-button': { padding: '8px 12px' },
    '.cm-textfield': { padding: '6px 8px' },
    '.cm-panel.cm-search [name=close], .cm-dialog-close': { padding: '6px 10px' },
    '.cm-panel.cm-search input[type=checkbox]': { width: '18px', height: '18px' },
  },
});

/* Panel wording — sentence case, like the rest of the app. */
const phrases = EditorState.phrases.of({
  next: 'Next',
  previous: 'Previous',
  all: 'All',
  'match case': 'Match case',
  regexp: 'Regex',
  'by word': 'Whole word',
  replace: 'Replace',
  'replace all': 'Replace all',
  Replace: 'Replace with',
  close: 'Close',
  'Go to line': 'Go to line',
  go: 'Go',
});

/* ── fold marker: Phosphor's CaretDown (bold), rotated when folded ────────── */
const SVG_NS = 'http://www.w3.org/2000/svg';
const CARET_DOWN =
  'M216.49,104.49l-80,80a12,12,0,0,1-17,0l-80-80a12,12,0,0,1,17-17L128,159l71.51-71.52a12,12,0,0,1,17,17Z';

function foldMarker(open: boolean): HTMLElement {
  const el = document.createElement('span');
  el.className = 'cm-fold-marker';
  el.dataset.open = String(open);
  el.title = open ? 'Fold' : 'Unfold';
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', '0 0 256 256');
  svg.setAttribute('fill', 'currentColor');
  svg.setAttribute('aria-hidden', 'true');
  const p = document.createElementNS(SVG_NS, 'path');
  p.setAttribute('d', CARET_DOWN);
  svg.append(p);
  el.append(svg);
  return el;
}

/* ── language detection (lazy) ───────────────────────────────────────────── */

/** Dotfiles and friends that language-data has no pattern for. */
const ALIASES: [RegExp, string][] = [
  [/^\.(bashrc|bash_profile|bash_aliases|bash_logout|profile|zshrc|zprofile|zshenv|zlogin|zlogout)$|\.zsh$/, 'Shell'],
  [/^\.env(\..+)?$|^\.(npmrc|editorconfig|gitconfig)$|\.(cfg|service|timer|socket|desktop)$/, 'Properties files'],
  [/^Dockerfile\..+|\.dockerfile$/i, 'Dockerfile'],
];

function describe(path: string): LanguageDescription | null {
  const base = path.split('/').pop() || path;
  const found =
    LanguageDescription.matchFilename(languages, base) ??
    LanguageDescription.matchFilename(languages, base.toLowerCase());
  if (found) return found;
  for (const [re, name] of ALIASES)
    if (re.test(base)) return LanguageDescription.matchLanguageName(languages, name, false);
  return null;
}

/** Markdown gets its fenced code blocks highlighted too, which language-data's own loader does not do. */
let markdownSupport: Promise<Extension> | null = null;
const loaded = new Map<LanguageDescription, Extension>();

function loadLanguage(desc: LanguageDescription): Promise<Extension> {
  if (desc.name === 'Markdown') {
    markdownSupport ??= import('@codemirror/lang-markdown').then(
      (m) => {
        const ext = m.markdown({ codeLanguages: languages });
        loaded.set(desc, ext);
        return ext;
      },
      (err: unknown) => {
        markdownSupport = null; // a failed chunk fetch may succeed next time
        throw err;
      },
    );
    return markdownSupport;
  }
  return desc.load().then((support) => {
    loaded.set(desc, support);
    return support;
  });
}

/* ── "open at line N" mark ───────────────────────────────────────────────── */
type Flash = { pos: number } | 'out' | null;
const flashEffect = StateEffect.define<Flash>();
const flashOn = Decoration.line({ class: 'cm-flash-line' });
const flashOut = Decoration.line({ class: 'cm-flash-line cm-flash-out' });

const flashField = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(deco, tr) {
    deco = deco.map(tr.changes);
    for (const e of tr.effects) {
      if (!e.is(flashEffect)) continue;
      if (e.value === null) deco = Decoration.none;
      else if (e.value === 'out') {
        let from = -1;
        deco.between(0, tr.state.doc.length, (f) => {
          from = f;
          return false;
        });
        deco = from < 0 ? Decoration.none : Decoration.set([flashOut.range(from)]);
      } else deco = Decoration.set([flashOn.range(e.value.pos)]);
    }
    return deco;
  },
  provide: (f) => EditorView.decorations.from(f),
});

const FLASH_HOLD_MS = 1800;
const FLASH_FADE_MS = 400;

/**
 * Jumps already made, so remounting (tab switch, raw ⇄ rendered) never jumps
 * twice. Marked a microtask late: StrictMode's mount → unmount → mount in dev
 * would otherwise spend the jump on the view it throws away.
 */
const jumped = new Set<number>();

/** A change from outside (store/disk), not the user — never echoed through onChange. */
const External = Annotation.define<boolean>();

/**
 * On a phone/iPad a read-only view stays non-editable: a contenteditable would
 * pop the soft keyboard on every tap. On a mouse it stays focusable, so the
 * keyboard (arrows, Mod-a, Mod-f) works in the viewer as well as the editor.
 */
const COARSE = typeof window !== 'undefined' && window.matchMedia?.('(pointer: coarse)').matches === true;

/**
 * A file is edited as CRLF only when every line break in it is one. A mixed file
 * would otherwise keep its lone `\n`s inside "lines"; it is split the default way
 * (and so saved with `\n`).
 */
function isCrlf(doc: string): boolean {
  return doc.includes('\r\n') && !/(^|[^\r])\n/.test(doc);
}

/** The smallest single change that turns `a` into `b` — keeps the cursor and scroll put. */
function diff(a: string, b: string): { from: number; to: number; insert: string } {
  let start = 0;
  const min = Math.min(a.length, b.length);
  while (start < min && a.charCodeAt(start) === b.charCodeAt(start)) start++;
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a.charCodeAt(endA - 1) === b.charCodeAt(endB - 1)) {
    endA--;
    endB--;
  }
  return { from: start, to: endA, insert: b.slice(start, endB) };
}

export default function CodeEditor({
  value,
  onChange,
  path,
  readOnly,
  onSave,
  gotoLine,
  wrap = false,
  onSearchOpenChange,
  className,
  ref,
}: CodeEditorProps) {
  const host = useRef<HTMLDivElement>(null);
  const viewRef = useRef<EditorView | null>(null);
  const [comps] = useState(() => ({ lang: new Compartment(), ro: new Compartment(), wrap: new Compartment() }));
  /** latest props for callbacks and for building a fresh state on a path change */
  const live = useRef({ onChange, onSave, onSearchOpenChange, readOnly, wrap, value });
  /** the last text this editor reported, so its own echo is recognised cheaply */
  const emitted = useRef<string | null>(null);
  const shownPath = useRef(path);
  const langSeq = useRef(0);
  const flashTimers = useRef<ReturnType<typeof setTimeout>[]>([]);

  useLayoutEffect(() => {
    live.current = { onChange, onSave, onSearchOpenChange, readOnly, wrap, value };
  });

  function roExtension(ro: boolean): Extension {
    return [EditorState.readOnly.of(ro), EditorView.editable.of(!ro || !COARSE)];
  }

  function makeState(doc: string, forPath: string): EditorState {
    const { readOnly: ro, wrap: wr } = live.current;
    const desc = describe(forPath);
    const ready = desc ? loaded.get(desc) : undefined;
    return EditorState.create({
      doc,
      extensions: [
        // keep a CRLF file CRLF — the default would rewrite every line ending on save
        isCrlf(doc) ? EditorState.lineSeparator.of('\r\n') : [],
        EditorState.allowMultipleSelections.of(true),
        lineNumbers(),
        highlightActiveLineGutter(),
        foldGutter({ markerDOM: foldMarker }),
        highlightSpecialChars(),
        history(),
        drawSelection(),
        dropCursor(),
        indentOnInput(),
        bracketMatching(),
        highlightActiveLine(),
        highlightSelectionMatches(),
        search({ top: true }),
        syntaxHighlighting(hljsHighlighter),
        keymap.of([
          {
            key: 'Mod-s',
            preventDefault: true,
            scope: 'editor search-panel',
            run: () => {
              live.current.onSave?.();
              return true;
            },
          },
          ...defaultKeymap,
          ...historyKeymap,
          ...searchKeymap,
          ...foldKeymap,
          indentWithTab,
        ]),
        comps.lang.of(ready ?? []),
        comps.ro.of(roExtension(ro)),
        comps.wrap.of(wr ? EditorView.lineWrapping : []),
        EditorView.contentAttributes.of({ 'aria-label': `Contents of ${forPath.split('/').pop() || forPath}` }),
        flashField,
        chrome,
        phrases,
        EditorView.updateListener.of((u) => {
          if (u.docChanged && !u.transactions.some((tr) => tr.annotation(External))) {
            // sliceDoc joins with the file's own line separator; doc.toString() is always `\n`
            const text = u.state.sliceDoc();
            emitted.current = text;
            live.current.onChange?.(text);
          }
          const was = searchPanelOpen(u.startState);
          const now = searchPanelOpen(u.state);
          if (was !== now) live.current.onSearchOpenChange?.(now);
        }),
      ],
    });
  }

  function applyLanguage(view: EditorView, forPath: string) {
    const seq = ++langSeq.current;
    const desc = describe(forPath);
    if (!desc) {
      view.dispatch({ effects: comps.lang.reconfigure([]) });
      return;
    }
    const ready = loaded.get(desc);
    if (ready) {
      view.dispatch({ effects: comps.lang.reconfigure(ready) });
      return;
    }
    loadLanguage(desc)
      .then((ext) => {
        if (seq !== langSeq.current || viewRef.current !== view) return;
        view.dispatch({ effects: comps.lang.reconfigure(ext) });
      })
      // an unloadable grammar is plain text, never an error
      .catch(() => {});
  }

  // create once; a path change swaps the state, not the view
  useLayoutEffect(() => {
    const view = new EditorView({ parent: host.current!, state: makeState(live.current.value, shownPath.current) });
    viewRef.current = view;
    return () => {
      flashTimers.current.forEach(clearTimeout);
      // the panel's Find button must not stay lit for a panel that is gone
      if (searchPanelOpen(view.state)) live.current.onSearchOpenChange?.(false);
      view.destroy();
      viewRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // a different file: fresh document, undo history, folds and language
  useLayoutEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    if (shownPath.current !== path) {
      shownPath.current = path;
      emitted.current = null;
      const hadSearch = searchPanelOpen(view.state);
      view.setState(makeState(value, path));
      if (hadSearch) live.current.onSearchOpenChange?.(false);
    }
    applyLanguage(view, path);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [path]);

  // outside changes (disk refresh, a save, view ⇄ edit) — never the editor's own echo
  useLayoutEffect(() => {
    const view = viewRef.current;
    if (!view || value === emitted.current) return;
    // an outside value is now what the editor shows: the last echo no longer describes
    // it, and a later change back to that text must not be mistaken for the echo
    emitted.current = null;
    const state = view.state;
    if (state.sliceDoc() === value) return;
    // the file's line endings changed underneath: the separator is fixed per state, so start a fresh one
    if (isCrlf(value) !== (state.facet(EditorState.lineSeparator) === '\r\n')) {
      const hadSearch = searchPanelOpen(state);
      view.setState(makeState(value, shownPath.current));
      if (hadSearch) live.current.onSearchOpenChange?.(false);
      applyLanguage(view, shownPath.current);
      return;
    }
    // diff in document coordinates (a line break is one position, whatever its bytes)
    const next = state.toText(value);
    const change = diff(state.doc.toString(), next.toString());
    view.dispatch({
      changes: { from: change.from, to: change.to, insert: next.slice(change.from, change.from + change.insert.length) },
      annotations: [External.of(true), Transaction.addToHistory.of(false)],
    });
  }, [value]);

  useEffect(() => {
    viewRef.current?.dispatch({ effects: comps.ro.reconfigure(roExtension(readOnly)) });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [readOnly]);

  useEffect(() => {
    viewRef.current?.dispatch({ effects: comps.wrap.reconfigure(wrap ? EditorView.lineWrapping : []) });
  }, [wrap, comps]);

  // open at line N: centre it, park the cursor there, mark it briefly.
  // Deliberately no focus() — the composer keeps the keyboard (§13).
  const gotoNonce = gotoLine?.nonce;
  useLayoutEffect(() => {
    const view = viewRef.current;
    if (!view || !gotoLine || jumped.has(gotoLine.nonce)) return;
    const nonce = gotoLine.nonce;
    queueMicrotask(() => jumped.add(nonce));
    const doc = view.state.doc;
    const line = doc.line(Math.min(Math.max(1, Math.floor(gotoLine.line)), doc.lines));
    flashTimers.current.forEach(clearTimeout);
    view.dispatch({
      selection: { anchor: line.from },
      effects: [EditorView.scrollIntoView(line.from, { y: 'center' }), flashEffect.of({ pos: line.from })],
    });
    const fade = setTimeout(() => {
      if (viewRef.current === view) view.dispatch({ effects: flashEffect.of('out') });
    }, FLASH_HOLD_MS);
    const clear = setTimeout(() => {
      if (viewRef.current === view) view.dispatch({ effects: flashEffect.of(null) });
    }, FLASH_HOLD_MS + FLASH_FADE_MS);
    flashTimers.current = [fade, clear];
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [gotoNonce, path]);

  useImperativeHandle(
    ref,
    () => ({
      toggleSearch() {
        const view = viewRef.current;
        if (!view) return;
        if (searchPanelOpen(view.state)) closeSearchPanel(view);
        else openSearchPanel(view);
      },
      openSearch() {
        if (viewRef.current) openSearchPanel(viewRef.current);
      },
      closeSearch() {
        const view = viewRef.current;
        if (!view || !searchPanelOpen(view.state)) return false;
        closeSearchPanel(view);
        return true;
      },
      focus() {
        viewRef.current?.focus();
      },
    }),
    [],
  );

  return <div ref={host} className={cn('min-h-0 text-[12.5px]', className)} />;
}
