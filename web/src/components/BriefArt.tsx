import type { CSSProperties } from 'react';
import type { ArtShape, Briefing, BriefingPrefs } from '../types';

/**
 * The day's look, made by the model rather than picked from a list.
 *
 * `briefStyle` turns the palette — two hues and a saturation — into the same
 * three tokens the named themes set, plus a second hue for the drawing. Every
 * tone is derived here at fixed lightness, so a palette can be any colour and
 * still read against its wash. A pinned theme wins: then the palette is ignored.
 *
 * It is a pure function — the caller passes whether the resolved theme is
 * light, rather than this reading `document` itself, so it stays testable and
 * never disagrees with what `useAppearance()` just told the rest of the page.
 *
 * `BriefArt` renders the drawing. The shapes arrive as validated data and each
 * becomes a real SVG element with numeric props, so nothing the model wrote is
 * ever parsed as markup. Colours are tokens that resolve to the palette.
 */
export function briefStyle(
  b: Briefing | null | undefined,
  prefs: BriefingPrefs | null | undefined,
  light = false,
): CSSProperties | undefined {
  if (!b?.palette || prefs?.theme.mode === 'fixed') return undefined;
  const { hue, hue2, sat } = b.palette;
  return light
    ? ({
        '--brief': `${hue} ${sat}% 45%`,
        '--brief-wash': `${hue} ${Math.round(sat * 0.45)}% 92%`,
        '--brief-ink': `${hue} ${Math.min(85, sat + 6)}% 32%`,
        '--brief-2': `${hue2} ${sat}% 48%`,
      } as CSSProperties)
    : ({
        '--brief': `${hue} ${sat}% 58%`,
        '--brief-wash': `${hue} ${Math.round(sat * 0.45)}% 15%`,
        '--brief-ink': `${hue} ${Math.min(85, sat + 6)}% 70%`,
        '--brief-2': `${hue2} ${sat}% 62%`,
      } as CSSProperties);
}

const PAINT: Record<string, string> = {
  a: 'hsl(var(--brief))',
  b: 'hsl(var(--brief-2))',
  ink: 'hsl(var(--brief-ink))',
  wash: 'hsl(var(--brief-wash))',
  none: 'none',
};
const fillOf = (s: ArtShape) => ('fill' in s ? s.fill : undefined);

export default function BriefArt({ art, className }: { art: NonNullable<Briefing['art']>; className?: string }) {
  return (
    <svg viewBox="0 0 100 60" preserveAspectRatio="xMidYMid slice" className={className} role="img" aria-label={art.motif || "Today's drawing"}>
      {art.shapes.map((s, i) => {
        const fill = fillOf(s);
        const common = {
          fill: s.t === 'line' ? 'none' : PAINT[fill ?? 'a'],
          stroke: s.stroke ? PAINT[s.stroke] : 'none',
          strokeWidth: s.sw ?? (s.stroke ? 1 : 0),
          opacity: s.o ?? 1,
          strokeLinecap: 'round' as const,
          strokeLinejoin: 'round' as const,
          vectorEffect: 'non-scaling-stroke' as const,
        };
        switch (s.t) {
          case 'circle': return <circle key={i} cx={s.cx} cy={s.cy} r={s.r} {...common} />;
          case 'ellipse': return <ellipse key={i} cx={s.cx} cy={s.cy} rx={s.rx} ry={s.ry} {...common} />;
          case 'rect': return <rect key={i} x={s.x} y={s.y} width={s.w} height={s.h} rx={s.rx} {...common} />;
          case 'line': return <line key={i} x1={s.x1} y1={s.y1} x2={s.x2} y2={s.y2} {...common} />;
          case 'path': return <path key={i} d={s.d} {...common} />;
          case 'polygon': return <polygon key={i} points={s.points} {...common} />;
          default: return null;
        }
      })}
    </svg>
  );
}
