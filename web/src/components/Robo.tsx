import type { CSSProperties } from 'react';

/**
 * The console's robot crew — original drawings, flat and outlined.
 *
 *   brand  the mascot: the palette's own primary body and highlight eyes, so it
 *          changes with the palette (Settings → Appearance)
 *   pip    round-headed, two whisker antennae, big white eyes      (--room-4)
 *   bolt   boxy, two ball antennae, round amber eyes               (--room-1)
 *   dot    wide head, a screen face with two glowing eyes          (--room-2)
 *
 * Every colour is a token (palette tokens, plus `--robo-ink` / `--robo-white`
 * from index.css, which are the same in every theme), so nothing here is a
 * colour literal and every robot reads on light and dark grounds. The
 * `thinking` mood moves — it is a status indicator and stops when the work does.
 * Idle robots stay still everywhere except inside the chat scene
 * (`ChatScene.tsx`), where they blink now and then — and that is pausable.
 * index.css gates every robot animation behind prefers-reduced-motion:
 * no-preference.
 *
 * `act` (wave / raise / cheer) and `look` (where the pupils point) are static
 * poses set through data attributes; index.css draws them, so they hold under
 * reduced motion too. Omitted, they change nothing.
 */
export type RoboKind = 'brand' | 'pip' | 'bolt' | 'dot';
export type RoboMood = 'idle' | 'thinking' | 'sleepy' | 'happy';
export type RoboAct = 'none' | 'wave' | 'raise' | 'cheer';
export type RoboLook = 'ahead' | 'left' | 'right' | 'up' | 'down' | 'up-left' | 'up-right' | 'down-left' | 'down-right';

const KINDS: Record<RoboKind, { body: string; eye: string }> = {
  brand: { body: 'var(--primary)', eye: 'var(--highlight)' },
  pip: { body: 'var(--room-4)', eye: 'var(--robo-white)' },
  bolt: { body: 'var(--room-1)', eye: 'var(--room-2)' },
  dot: { body: 'var(--room-2)', eye: 'var(--room-4)' },
};

const hsl = (v: string, a = 1) => (a === 1 ? `hsl(${v})` : `hsl(${v} / ${a})`);

/** A stable robot for an id — each running agent keeps its own buddy. */
export function roboFor(id: string): RoboKind {
  let h = 0;
  for (let i = 0; i < id.length; i++) h = (h * 31 + id.charCodeAt(i)) | 0;
  return (['pip', 'bolt', 'dot'] as const)[Math.abs(h) % 3];
}

export default function Robo({
  kind = 'brand',
  mood = 'idle',
  act = 'none',
  look = 'ahead',
  full = false,
  size = 24,
  label,
  className,
  style,
}: {
  kind?: RoboKind;
  mood?: RoboMood;
  /** a pose of the arms (full robots only) */
  act?: RoboAct;
  /** where the pupils point */
  look?: RoboLook;
  /** the whole robot (head, body, arms, feet) rather than just the head */
  full?: boolean;
  /** rendered height in px */
  size?: number;
  /** spoken name; without one the drawing is decorative */
  label?: string;
  className?: string;
  style?: CSSProperties;
}) {
  const c = KINDS[kind];
  const ink = hsl('var(--robo-ink)');
  const body = hsl(c.body);
  const eye = hsl(c.eye);
  const h = full ? 92 : 64;
  // closed eyes: a sleepy droop or a happy ^ ^ — otherwise the open eyes
  const closed =
    mood === 'sleepy' ? 'M20 32 q5 3 10 0 M34 32 q5 3 10 0' : mood === 'happy' ? 'M20 33.5 q5 -6 10 0 M34 33.5 q5 -6 10 0' : null;
  // Colours go through `style`, never presentation attributes: var() inside an SVG
  // `fill="…"` attribute is not reliable across browsers, inside a style it is.
  const paint = (fill: string, outline = true, width = 2.2): { style: CSSProperties } => ({
    style: { fill, ...(outline ? { stroke: ink, strokeWidth: width, strokeLinejoin: 'round', strokeLinecap: 'round' } : {}) },
  });
  const line = (color: string, width = 2.2): { style: CSSProperties } => ({
    style: { fill: 'none', stroke: color, strokeWidth: width, strokeLinecap: 'round', strokeLinejoin: 'round' },
  });
  const tipFill = kind === 'brand' ? eye : hsl('var(--room-1)');

  return (
    <svg
      viewBox={`0 0 64 ${h}`}
      height={size}
      width={(size * 64) / h}
      className={['robo', className].filter(Boolean).join(' ')}
      data-mood={mood}
      data-act={act === 'none' ? undefined : act}
      data-look={look === 'ahead' ? undefined : look}
      style={style}
      {...(label ? { role: 'img', 'aria-label': label } : { 'aria-hidden': true })}
    >
      {/* ── antennae ── */}
      {kind === 'pip' ? (
        <>
          <path d="M24 16 L20 4 M28 15 L27 5 M40 16 L44 4" {...line(ink, 1.8)} />
          <circle className="robo-tip" cx="20" cy="4" r="1.8" {...paint(eye, true, 1.4)} />
          <circle className="robo-tip" cx="44" cy="4" r="1.8" {...paint(eye, true, 1.4)} />
        </>
      ) : kind === 'dot' ? (
        <>
          <path d="M32 14 V7" {...line(ink)} />
          <rect className="robo-tip" x="27" y="3" width="10" height="5" rx="2.5" {...paint(body)} />
        </>
      ) : (
        <>
          <path d="M22 15 Q16 10 18 4 M42 15 Q48 10 46 4" {...line(ink)} />
          <circle className="robo-tip" cx="18" cy="4.5" r="3.6" {...paint(tipFill)} />
          <circle className="robo-tip" cx="46" cy="4.5" r="3.6" {...paint(tipFill)} />
        </>
      )}

      {/* ── ears ── */}
      <rect x={kind === 'dot' ? 1.5 : 5} y="26" width="6" height="13" rx="2.5" {...paint(body)} />
      <rect x={kind === 'dot' ? 56.5 : 53} y="26" width="6" height="13" rx="2.5" {...paint(body)} />

      {/* ── head ── */}
      {kind === 'pip' ? (
        <rect x="9" y="14" width="46" height="38" rx="17" {...paint(body)} />
      ) : kind === 'dot' ? (
        <rect x="6" y="13" width="52" height="36" rx="8" {...paint(body)} />
      ) : (
        <rect x="10" y="14" width="44" height="36" rx="9" {...paint(body)} />
      )}

      {/* ── face ── */}
      {kind === 'dot' ? (
        <rect x="12" y="19" width="40" height="24" rx="6" {...paint(ink, false)} />
      ) : kind === 'pip' ? null : (
        <rect x="16" y="20" width="32" height="22" rx="7" {...paint(ink, false)} />
      )}

      {/* ── eyes (the blink is a scaleY on this group, in index.css) ── */}
      <g className="robo-eyes">
        {closed ? (
          <path d={closed} {...line(kind === 'pip' ? ink : eye, 2.4)} />
        ) : kind === 'dot' ? (
          <>
            <ellipse cx="24" cy="31" rx="5.5" ry="6" {...paint(eye, false)} />
            <ellipse cx="40" cy="31" rx="5.5" ry="6" {...paint(eye, false)} />
            <g className="robo-pupils">
              <circle cx="24" cy="31" r="2.6" {...paint(ink, false)} />
              <circle cx="40" cy="31" r="2.6" {...paint(ink, false)} />
            </g>
          </>
        ) : (
          <>
            <circle cx="24.5" cy="31" r={kind === 'pip' ? 7 : 6} {...paint(eye, kind === 'pip')} />
            <circle cx="39.5" cy="31" r={kind === 'pip' ? 7 : 6} {...paint(eye, kind === 'pip')} />
            <g className="robo-pupils">
              <circle cx="25.5" cy="31.5" r={kind === 'pip' ? 3 : 2.6} {...paint(ink, false)} />
              <circle cx="40.5" cy="31.5" r={kind === 'pip' ? 3 : 2.6} {...paint(ink, false)} />
            </g>
          </>
        )}
      </g>

      {/* ── mouth ── */}
      {kind === 'pip' ? (
        <path d="M28 44 q4 2.5 8 0" {...line(ink, 2)} />
      ) : kind === 'dot' ? null : (
        <path d="M28 38.5 h8" {...line(eye, 2)} />
      )}

      {/* ── body ── */}
      {full && (
        <>
          <rect x="27" y="50" width="10" height="6" {...paint(ink)} />
          {/* arms */}
          <rect className="robo-arm robo-arm-l" x="5" y="59" width="7" height="17" rx="3.5" {...paint(body)} />
          <rect className="robo-arm robo-arm-r" x="52" y="59" width="7" height="17" rx="3.5" {...paint(body)} />
          {/* torso */}
          <rect x={kind === 'pip' ? 15 : 13} y="55" width={kind === 'pip' ? 34 : 38} height="26" rx={kind === 'pip' ? 11 : 6} {...paint(body)} />
          <circle cx="32" cy="67" r="5" {...paint(eye)} />
          <path d="M22 75 h6 M36 75 h6" {...line(ink)} />
          {/* feet */}
          <rect x="17" y="81" width="12" height="8" rx="3" {...paint(ink)} />
          <rect x="35" y="81" width="12" height="8" rx="3" {...paint(ink)} />
        </>
      )}
    </svg>
  );
}

/** The three companions side by side — the empty-state picture. */
export function RoboCrew({ size = 84 }: { size?: number }) {
  return (
    <div className="flex items-end justify-center gap-3" aria-hidden>
      <Robo kind="pip" full size={size * 0.9} />
      <Robo kind="bolt" full size={size} />
      <Robo kind="dot" full size={size * 0.9} />
    </div>
  );
}
