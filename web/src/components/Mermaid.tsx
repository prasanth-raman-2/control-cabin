import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode, type PointerEvent as ReactPointerEvent } from 'react';
import { createPortal } from 'react-dom';
import { ArrowsOut, Copy, CornersIn, Minus, Plus, X } from '@phosphor-icons/react';
import { useAppearance } from '@/lib/appearance';

/**
 * Mermaid diagrams inside the markdown viewer.
 *
 * A ```mermaid fence stops being a code block and becomes the picture it
 * describes — in chat answers, in the file preview panel, anywhere `Markdown`
 * renders (see `Message.tsx`'s `pre` override, which is the only caller).
 *
 * Three things this has to get right:
 *
 * 1. **Weight.** mermaid is ~500 kB of JavaScript — several times the size of
 *    the eager chat chunk. It is therefore `import()`ed on first sight of a
 *    diagram and never before, and the promise is cached module-wide so a
 *    transcript full of diagrams pays for it once.
 * 2. **Theme.** mermaid cannot read CSS custom properties, exactly like xterm
 *    (see `terminalTheme()`), so the console's tokens are resolved to hex here
 *    and handed over as `themeVariables`. `useAppearance()` re-runs the effect
 *    on every mode/palette change, so a diagram recolours with the app instead
 *    of staying on last night's palette.
 * 3. **Half-written source.** In a live chat the fence arrives one delta at a
 *    time and is invalid for most of its life. `parse()` gates the render, and
 *    anything that does not parse falls back to the code block it came from —
 *    a soft state, never a red error, and it turns into a diagram the moment
 *    the closing fence lands.
 * 4. **The author's own colours.** A diagram that says `style F fill:#ffe0e0`
 *    is written for a white page. Its label keeps the theme's ink, which on a
 *    dark theme is near-white — pale text on a pale fill, invisible. Theme
 *    variables cannot fix that (the author's fill wins by specificity and is
 *    not known until render), so `repaintAuthorFills` re-inks those labels
 *    afterwards, from the same tokens. See its own comment.
 */

let mermaidPromise: Promise<typeof import('mermaid').default> | null = null;
function loadMermaid(): Promise<typeof import('mermaid').default> {
  mermaidPromise ??= import('mermaid').then((m) => m.default);
  return mermaidPromise;
}

let seq = 0;

/**
 * `--background` and friends hold a bare HSL triple (`160 12% 8%`), which is
 * only a colour once `hsl()` wraps it. mermaid hands its colours to khroma to
 * lighten and darken, and khroma does not understand the space-separated form,
 * so the triple is converted to hex here rather than passed through.
 */
function hexFromToken(cs: CSSStyleDeclaration, name: string, fallback: string): string {
  const raw = cs.getPropertyValue(name).trim();
  const m = /^([\d.]+)\s+([\d.]+)%\s+([\d.]+)%$/.exec(raw);
  if (!m) return raw.startsWith('#') ? raw : fallback;
  const h = Number(m[1]) / 360;
  const s = Number(m[2]) / 100;
  const l = Number(m[3]) / 100;
  const f = (n: number): number => {
    const k = (n + h * 12) % 12;
    const a = s * Math.min(l, 1 - l);
    return l - a * Math.max(-1, Math.min(k - 3, Math.min(9 - k, 1)));
  };
  const byte = (v: number) =>
    Math.round(Math.max(0, Math.min(1, v)) * 255)
      .toString(16)
      .padStart(2, '0');
  return `#${byte(f(0))}${byte(f(8))}${byte(f(4))}`;
}

/** The console's palette, in the shape mermaid's `base` theme expects. */
function themeVariables(dark: boolean): Record<string, string | boolean> {
  const cs = getComputedStyle(document.documentElement);
  const t = (name: string, fallback: string) => hexFromToken(cs, name, fallback);
  const background = t('--card', dark ? '#191f1d' : '#fdfdfc');
  const ink = t('--foreground', dark ? '#eae5dc' : '#1a2320');
  const border = t('--border', dark ? '#2f3734' : '#dedbd3');
  const secondary = t('--secondary', dark ? '#262c2a' : '#ece9e4');
  const accent = t('--accent', dark ? '#29322f' : '#dee8e3');
  const accentInk = t('--accent-foreground', dark ? '#9fc6b2' : '#2d5844');
  const muted = t('--muted-foreground', dark ? '#a39c8f' : '#5e6e68');
  const primary = t('--primary', dark ? '#85b79e' : '#3d7158');
  const highlight = t('--highlight', dark ? '#ceae64' : '#8c6117');
  const destructive = t('--destructive', dark ? '#cb5e4d' : '#b63d2b');
  const font = cs.getPropertyValue('--font-sans').trim() || 'ui-sans-serif, system-ui, sans-serif';

  return {
    // A real boolean: mermaid branches on this, and the string 'false' is truthy.
    darkMode: dark,
    background,
    fontFamily: font,
    fontSize: '13px',

    // nodes
    primaryColor: secondary,
    primaryTextColor: ink,
    primaryBorderColor: border,
    secondaryColor: accent,
    secondaryTextColor: accentInk,
    secondaryBorderColor: border,
    tertiaryColor: background,
    tertiaryTextColor: ink,
    tertiaryBorderColor: border,
    mainBkg: secondary,
    nodeBorder: border,
    nodeTextColor: ink,
    textColor: ink,
    titleColor: ink,

    // edges
    lineColor: muted,
    edgeLabelBackground: background,
    labelBackground: background,
    labelBoxBkgColor: secondary,
    labelBoxBorderColor: border,
    labelTextColor: ink,

    // clusters / subgraphs
    clusterBkg: background,
    clusterBorder: border,

    // sequence
    actorBkg: secondary,
    actorBorder: border,
    actorTextColor: ink,
    actorLineColor: muted,
    signalColor: ink,
    signalTextColor: ink,
    noteBkgColor: accent,
    noteBorderColor: border,
    noteTextColor: accentInk,
    activationBkgColor: accent,
    activationBorderColor: border,
    sequenceNumberColor: background,

    // gantt / state / class
    altBackground: background,
    gridColor: border,
    todayLineColor: highlight,
    taskBkgColor: secondary,
    taskTextColor: ink,
    taskTextOutsideColor: ink,
    taskTextDarkColor: ink,
    taskBorderColor: border,
    activeTaskBkgColor: accent,
    activeTaskBorderColor: primary,
    doneTaskBkgColor: background,
    doneTaskBorderColor: border,
    critBorderColor: destructive,
    critBkgColor: destructive,

    // pie / journey
    pie1: primary,
    pie2: highlight,
    pie3: accentInk,
    pie4: muted,
    pieTitleTextColor: ink,
    pieSectionTextColor: background,
    pieStrokeColor: border,
    pieOuterStrokeColor: border,

    // git graph
    git0: primary,
    git1: highlight,
    git2: accentInk,
    git3: destructive,
    gitBranchLabel0: background,
    gitBranchLabel1: background,
    commitLabelColor: ink,
    commitLabelBackground: background,
  };
}

/** The two inks the repaint pass chooses between — both from the tokens, so a
 *  relabelled node still belongs to the palette. In dark mode `ground` is the
 *  near-black that reads on an author's pastel fill; in light mode it is the
 *  near-white that reads on their dark one. Between them every fill is covered. */
function inks(dark: boolean): { theme: string; ground: string } {
  const cs = getComputedStyle(document.documentElement);
  return {
    theme: hexFromToken(cs, '--foreground', dark ? '#eae5dc' : '#1a2320'),
    ground: hexFromToken(cs, '--background', dark ? '#121715' : '#f8f6f2'),
  };
}

type RGB = [number, number, number];

function parseColor(value: string | null | undefined): RGB | null {
  if (!value) return null;
  const v = value.trim().toLowerCase();
  if (!v || v === 'none' || v === 'transparent') return null;
  const hex = /^#([0-9a-f]{3}|[0-9a-f]{6})$/.exec(v);
  if (hex) {
    const h = hex[1].length === 3 ? hex[1].replace(/./g, (c) => c + c) : hex[1];
    return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)];
  }
  const rgb = /^rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)/.exec(v);
  return rgb ? [Number(rgb[1]), Number(rgb[2]), Number(rgb[3])] : null;
}

/** WCAG relative luminance, and the ratio built on it. */
function luminance([r, g, b]: RGB): number {
  const channel = (c: number) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
}

function contrast(a: RGB, b: RGB): number {
  const [hi, lo] = luminance(a) > luminance(b) ? [luminance(a), luminance(b)] : [luminance(b), luminance(a)];
  return (hi + 0.05) / (lo + 0.05);
}

/** Body-text contrast. A node label is small text, so 4.5:1, not 3:1. */
const MIN_CONTRAST = 4.5;

/**
 * Re-ink node labels that the diagram's own `style`/`classDef` fills made
 * unreadable.
 *
 * Almost every mermaid diagram in the wild was written against a white page:
 * `style F fill:#ffe0e0` for "risky", `fill:#e0ffe0` for "safe". Those fills
 * are inline on the shape and beat anything `themeVariables` can say, while
 * the *label* keeps `nodeTextColor` — near-white on a dark theme. The result
 * is a pale label on a pale fill: the node reads as empty.
 *
 * So: measure. For every node, take the fill actually rendered, and if the
 * theme's ink fails 4.5:1 against it, swap in whichever of the two token inks
 * does better. A label whose colour the author set explicitly is left alone —
 * they meant that — and a diagram that never names a fill never enters the
 * loop at all, because the theme's own pairs already pass.
 */
/**
 * The fill a label is sitting on: climb from the label until an ancestor holds
 * a shape with a real fill, and take the innermost one. Bounded, so a label
 * floating on the diagram's own ground stops at nothing rather than picking up
 * the outermost background of the whole drawing.
 */
function fillBehind(label: Element, root: Element): RGB | null {
  let node: Element | null = label.parentElement;
  for (let depth = 0; node && node !== root && depth < 5; depth += 1, node = node.parentElement) {
    for (const shape of node.children) {
      if (shape === label || shape.contains(label)) continue;
      if (!/^(rect|polygon|ellipse|circle|path)$/i.test(shape.tagName)) continue;
      const fill = parseColor((shape as SVGElement).style?.fill || shape.getAttribute('fill'));
      if (fill) return fill;
    }
  }
  return null;
}

function repaintAuthorFills(svg: string, theme: string, ground: string): string {
  const themeRGB = parseColor(theme);
  const groundRGB = parseColor(ground);
  if (!themeRGB || !groundRGB) return svg;
  try {
    // Parsed as HTML, not XML: the parser is forgiving, and mermaid's HTML
    // labels arrive as xhtml inside `foreignObject`, which strict XML parsing
    // rejects outright for one stray attribute.
    const doc = new DOMParser().parseFromString(svg, 'text/html');
    const root = doc.body.querySelector('svg');
    if (!root) return svg;
    let changed = false;

    // Walk labels, not node classes. Every diagram type names its groups
    // differently (`g.node`, `g.mindmap-node`, `g.classGroup`, `.actor`,
    // slices, bars…) and enumerating them means a new mermaid release
    // silently stops being covered. A label plus the nearest filled shape
    // above it is the one shape every diagram shares.
    for (const label of root.querySelectorAll('text, tspan, foreignObject div, foreignObject span, foreignObject p')) {
      const el = label as HTMLElement & SVGElement;
      if (!el.textContent?.trim()) continue;
      // An explicit colour is the author's decision, not a default to fix.
      if (el.getAttribute('fill') || /(^|[;\s])color\s*:/.test(el.getAttribute('style') ?? '')) continue;

      const behind = fillBehind(el, root);
      if (!behind) continue;
      if (contrast(themeRGB, behind) >= MIN_CONTRAST) continue;
      if (contrast(groundRGB, behind) <= contrast(themeRGB, behind)) continue; // neither reads

      // `color` carries HTML labels, `fill` carries SVG ones; setting both is
      // how one pass covers `htmlLabels` on and off without branching.
      el.style.setProperty('color', ground);
      el.style.setProperty('fill', ground);
      changed = true;
    }
    return changed ? root.outerHTML : svg;
  } catch {
    // Never let a cosmetic pass cost the diagram itself.
    return svg;
  }
}

interface State {
  svg: string | null;
  failed: boolean;
}

export function MermaidBlock({ chart, fallback }: { chart: string; fallback: ReactNode }) {
  const { resolved, palette } = useAppearance();
  const [{ svg, failed }, setState] = useState<State>({ svg: null, failed: false });
  const [zoomed, setZoomed] = useState(false);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    let cancelled = false;
    const source = chart.trim();
    if (!source) {
      setState({ svg: null, failed: true });
      return;
    }
    // A streaming fence changes on every delta; without this coalescing pause
    // every one of them would start its own parse and its own render.
    const timer = setTimeout(() => {
      void (async () => {
        try {
          const mermaid = await loadMermaid();
          if (cancelled) return;
          mermaid.initialize({
            startOnLoad: false,
            // `strict` runs every label through DOMPurify: diagrams come from
            // the model and from files on disk, neither of which is trusted.
            securityLevel: 'strict',
            theme: 'base',
            themeVariables: themeVariables(resolved === 'dark'),
            flowchart: { curve: 'basis', useMaxWidth: true },
            sequence: { useMaxWidth: true },
            gantt: { useMaxWidth: true },
          });
          // Half a diagram is the normal state of a streaming fence — gate on a
          // successful parse so an incomplete one shows its source, not a red box.
          const ok = await mermaid.parse(source, { suppressErrors: true });
          if (cancelled) return;
          if (!ok) {
            setState({ svg: null, failed: true });
            return;
          }
          const { svg: rendered } = await mermaid.render(`mmd-${++seq}`, source);
          const ink = inks(resolved === 'dark');
          if (!cancelled) setState({ svg: repaintAuthorFills(rendered, ink.theme, ink.ground), failed: false });
        } catch {
          // A chunk that will not load, or a diagram type this version does not
          // know: the source is still the answer, so show that.
          if (!cancelled) setState({ svg: null, failed: true });
        }
      })();
    }, 90);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [chart, resolved, palette]);

  if (failed || !svg) {
    // Nothing rendered yet: the fence, exactly as it was written. A diagram
    // still streaming and one mermaid cannot parse look the same on purpose —
    // both are "here is what it says", never an error.
    return <>{fallback}</>;
  }

  const copy = () => {
    void navigator.clipboard?.writeText(chart).then(
      () => {
        setCopied(true);
        setTimeout(() => setCopied(false), 1200);
      },
      () => {},
    );
  };

  return (
    <>
      <figure className="mermaid-figure">
        {/* mermaid's own output, already sanitised by DOMPurify under
            securityLevel: 'strict'. */}
        <div className="mermaid-svg" dangerouslySetInnerHTML={{ __html: svg }} />
        <div className="mermaid-actions">
          <button type="button" onClick={copy} title="Copy the diagram source" aria-label="Copy the diagram source">
            <Copy size={13} />
            {copied && <span className="text-[11px]">Copied</span>}
          </button>
          <button type="button" onClick={() => setZoomed(true)} title="Open larger" aria-label="Open the diagram larger">
            <ArrowsOut size={13} />
          </button>
        </div>
      </figure>
      {/* portaled: the transcript scroller's mask makes it a stacking context, which would
          pin a fixed canvas under the composer, the agent dock and the chat scene */}
      {zoomed && createPortal(<ZoomCanvas svg={svg} onClose={() => setZoomed(false)} />, document.body)}
    </>
  );
}

const MIN_SCALE = 0.1;
const MAX_SCALE = 8;
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

interface View {
  k: number;
  x: number;
  y: number;
}

/**
 * The diagram, full screen, on a canvas you can actually work with: drag to
 * pan, wheel or pinch to zoom about the pointer, +/− and Fit for the times a
 * trackpad gesture is not what you have.
 *
 * The first version put the rendered SVG in a scrolling box and called it zoom.
 * It was not: mermaid's own `max-width: 100%` had already scaled the drawing to
 * the container, so "open larger" opened it at exactly the size it already was,
 * over a translucent backdrop that left the whole app legible behind it. Hence
 * the two things this does before anything else — pin the SVG to the natural
 * size in its `viewBox`, and paint an opaque ground.
 */
function ZoomCanvas({ svg, onClose }: { svg: string; onClose: () => void }) {
  const viewportRef = useRef<HTMLDivElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const natural = useRef({ w: 0, h: 0 });
  const [view, setView] = useState<View>({ k: 1, x: 0, y: 0 });
  const [grabbing, setGrabbing] = useState(false);

  /** Live pointers, so one finger pans and two pinch without a mode flag. */
  const pointers = useRef(new Map<number, { x: number; y: number }>());
  const gesture = useRef<{ dist: number; k: number; cx: number; cy: number } | null>(null);
  const pan = useRef<{ px: number; py: number; x: number; y: number } | null>(null);

  /** Scale so the whole drawing is visible, and centre it. */
  const fit = useCallback(() => {
    const vp = viewportRef.current;
    const { w, h } = natural.current;
    if (!vp || !w || !h) return;
    const pad = 48;
    const k = clamp(Math.min((vp.clientWidth - pad) / w, (vp.clientHeight - pad) / h), MIN_SCALE, 1);
    setView({ k, x: (vp.clientWidth - w * k) / 2, y: (vp.clientHeight - h * k) / 2 });
  }, []);

  // Layout effect, not effect: the SVG has to be measured and the first view
  // computed before paint, or the diagram is visibly placed twice.
  useLayoutEffect(() => {
    const stage = stageRef.current;
    if (!stage) return;
    stage.innerHTML = svg;
    const el = stage.querySelector('svg');
    if (el) {
      // mermaid ships `width="100%"` + `max-width` so the inline figure can
      // scale. On the canvas the drawing owns its size and the transform does
      // the scaling, so the viewBox becomes the real geometry.
      const box = (el.getAttribute('viewBox') ?? '').split(/[\s,]+/).map(Number);
      const w = box.length === 4 && box[2] > 0 ? box[2] : el.getBoundingClientRect().width;
      const h = box.length === 4 && box[3] > 0 ? box[3] : el.getBoundingClientRect().height;
      natural.current = { w, h };
      el.style.maxWidth = 'none';
      el.style.width = `${w}px`;
      el.style.height = `${h}px`;
    }
    fit();
  }, [svg, fit]);

  /** Zoom by `factor` about a point in viewport coordinates. */
  const zoomAt = useCallback((factor: number, px: number, py: number) => {
    setView((v) => {
      const k = clamp(v.k * factor, MIN_SCALE, MAX_SCALE);
      const ratio = k / v.k;
      // Keep whatever is under (px, py) exactly where it is.
      return { k, x: px - (px - v.x) * ratio, y: py - (py - v.y) * ratio };
    });
  }, []);

  const zoomCentre = useCallback(
    (factor: number) => {
      const vp = viewportRef.current;
      if (!vp) return;
      zoomAt(factor, vp.clientWidth / 2, vp.clientHeight / 2);
    },
    [zoomAt],
  );

  // Wheel has to be a non-passive listener to be preventable, which React's
  // onWheel is not — without this the page behind scrolls while you zoom.
  useEffect(() => {
    const vp = viewportRef.current;
    if (!vp) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const rect = vp.getBoundingClientRect();
      // ctrl+wheel is what a trackpad pinch sends; both zoom, at different rates.
      const step = e.ctrlKey ? 0.01 : 0.0018;
      zoomAt(Math.exp(-e.deltaY * step), e.clientX - rect.left, e.clientY - rect.top);
    };
    vp.addEventListener('wheel', onWheel, { passive: false });
    return () => vp.removeEventListener('wheel', onWheel);
  }, [zoomAt]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
      else if (e.key === '+' || e.key === '=') zoomCentre(1.25);
      else if (e.key === '-' || e.key === '_') zoomCentre(1 / 1.25);
      else if (e.key === '0') fit();
      else return;
      e.preventDefault();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose, zoomCentre, fit]);

  /** Viewport-relative coordinates — the frame every gesture is measured in. */
  const local = (e: { clientX: number; clientY: number }) => {
    const rect = viewportRef.current!.getBoundingClientRect();
    return { x: e.clientX - rect.left, y: e.clientY - rect.top };
  };

  const onPointerDown = (e: ReactPointerEvent) => {
    (e.target as Element).setPointerCapture?.(e.pointerId);
    const p = local(e);
    pointers.current.set(e.pointerId, p);
    if (pointers.current.size === 2) {
      const [a, b] = [...pointers.current.values()];
      gesture.current = {
        dist: Math.hypot(a.x - b.x, a.y - b.y),
        k: view.k,
        cx: (a.x + b.x) / 2,
        cy: (a.y + b.y) / 2,
      };
      pan.current = null;
      setGrabbing(false);
    } else if (pointers.current.size === 1) {
      pan.current = { px: p.x, py: p.y, x: view.x, y: view.y };
      setGrabbing(true);
    }
  };

  const onPointerMove = (e: ReactPointerEvent) => {
    if (!pointers.current.has(e.pointerId)) return;
    const p = local(e);
    pointers.current.set(e.pointerId, p);

    if (pointers.current.size >= 2 && gesture.current) {
      const [a, b] = [...pointers.current.values()];
      const dist = Math.hypot(a.x - b.x, a.y - b.y);
      if (dist > 0) {
        const g = gesture.current;
        const k = clamp((g.k * dist) / g.dist, MIN_SCALE, MAX_SCALE);
        setView((v) => {
          const ratio = k / v.k;
          return { k, x: g.cx - (g.cx - v.x) * ratio, y: g.cy - (g.cy - v.y) * ratio };
        });
      }
      return;
    }
    if (pan.current) {
      const d = pan.current;
      setView((v) => ({ ...v, x: d.x + (p.x - d.px), y: d.y + (p.y - d.py) }));
    }
  };

  const endPointer = (e: ReactPointerEvent) => {
    pointers.current.delete(e.pointerId);
    if (pointers.current.size < 2) gesture.current = null;
    if (pointers.current.size === 0) {
      pan.current = null;
      setGrabbing(false);
    }
  };

  return (
    <div className="mermaid-zoom" role="dialog" aria-modal="true" aria-label="Diagram">
      <div className="mermaid-zoom-bar">
        <button type="button" onClick={() => zoomCentre(1 / 1.25)} aria-label="Zoom out" title="Zoom out (−)">
          <Minus size={15} />
        </button>
        <span className="mermaid-zoom-level" aria-live="polite">{Math.round(view.k * 100)}%</span>
        <button type="button" onClick={() => zoomCentre(1.25)} aria-label="Zoom in" title="Zoom in (+)">
          <Plus size={15} />
        </button>
        <button type="button" onClick={fit} aria-label="Fit to window" title="Fit to window (0)">
          <CornersIn size={15} />
        </button>
        <div className="mermaid-zoom-hint">drag to pan · scroll to zoom</div>
        <button type="button" onClick={onClose} aria-label="Close" title="Close (Esc)">
          <X size={15} />
        </button>
      </div>
      <div
        ref={viewportRef}
        className="mermaid-zoom-viewport"
        data-grabbing={grabbing || undefined}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={endPointer}
        onPointerCancel={endPointer}
        onDoubleClick={(e) => {
          const p = local(e);
          zoomAt(1.6, p.x, p.y);
        }}
      >
        <div
          ref={stageRef}
          className="mermaid-zoom-stage"
          style={{ transform: `translate(${view.x}px, ${view.y}px) scale(${view.k})` }}
        />
      </div>
    </div>
  );
}
