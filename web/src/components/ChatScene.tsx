import { memo, useEffect, useRef, useState, type CSSProperties, type ReactNode, type WheelEvent } from 'react';
import { Pause, Play, Question } from '@phosphor-icons/react';
import { useStore } from '../store';
import type { ChatState } from '../types';
import { setAppearance, useAppearance } from '@/lib/appearance';
import Robo, { roboFor, type RoboAct, type RoboKind, type RoboLook, type RoboMood } from './Robo';
import { isAgent } from './ChatStatusBar';

/**
 * The chat scene: Pip, Bolt and Dot live in the chat pane.
 *
 *   gutter / wide  the gutters beside the 48rem message column hold the moon or
 *                  sun and the crew: Pip on
 *                  the floor at the left under a sprout shelf (running agents sit
 *                  there as mini heads), Bolt on the floor at the right with a
 *                  gear, Dot on a shelf above him.
 *   peek           a narrow pane (phones, or the file panel open) gets three heads
 *                  peeking over the composer's top edge instead, in their own
 *                  20px strip. No sky, no loops, not interactive.
 *
 * The doodle pattern runs across the whole stage at every tier: full strength in
 * the gutters, a faint wash (--scene-mid of it) behind the message column, so the
 * middle is never a blank slab and text still sits on a quiet ground. Nothing
 * else ever sits behind or over text. The crew reacts to what happens
 * (typing, sending, Claude working or waiting on a permission, a turn finishing,
 * a long quiet spell, a poke) through primitive store selectors, so streamed
 * tokens never re-render it. No network, no model calls. Motion is gated by
 * `sceneMotion` (Settings, and the pause button here) and by
 * prefers-reduced-motion in index.css ("Chat scene").
 */

export type SceneTier = 'peek' | 'gutter' | 'wide';
type Member = 'pip' | 'bolt' | 'dot';
type Phase = 'rest' | 'work' | 'ask';
type Burst = 'none' | 'wave' | 'cheer';

interface SceneProps {
  chatId: string;
  tier: SceneTier;
  typing: boolean;
  sendTick: number;
}

/** The stage's width decides the tier; a hidden pane (width 0) keeps the last one. */
export function usePaneTier(el: HTMLElement | null): SceneTier {
  const [tier, setTier] = useState<SceneTier>('peek');
  useEffect(() => {
    if (!el || typeof ResizeObserver === 'undefined') return;
    const measure = (w: number) => {
      if (w === 0) return;
      setTier(w >= 1344 ? 'wide' : w >= 1024 ? 'gutter' : 'peek');
    };
    measure(el.clientWidth);
    const ro = new ResizeObserver((entries) => measure(entries[0].contentRect.width));
    ro.observe(el);
    return () => ro.disconnect();
  }, [el]);
  return tier;
}

/* ── signals: every selector returns a primitive ───────────────────────────── */

function phaseOf(c: ChatState | undefined): Phase {
  if (!c || c.replaying) return 'rest';
  if (c.perms.length > 0) return 'ask';
  return c.running ? 'work' : 'rest';
}

/** e.g. "pip,dot" — the buddies of the running agents, at most three */
function helpersOf(c: ChatState | undefined): string {
  if (!c?.bgTasks?.length) return '';
  return c.bgTasks
    .filter((t) => isAgent(t) && t.toolUseId)
    .slice(0, 3)
    .map((t) => roboFor(t.toolUseId!))
    .join(',');
}

const NAP_AFTER = 240_000;
const WAVE_MS = 1400;
const CHEER_MS = 1600;
const BOOP_MS = 900;
const CHEER_MIN_WORK = 4000;

interface CrewState {
  phase: Phase;
  typing: boolean;
  nap: boolean;
  burst: Burst;
  boop: { who: Member; spin: boolean } | null;
  helpers: RoboKind[];
  onBoop: (who: Member) => void;
}

function useCrew(chatId: string, typing: boolean, sendTick: number): CrewState {
  const phase = useStore((s) => phaseOf(s.chats[chatId]));
  const helperKey = useStore((s) => helpersOf(s.chats[chatId]));
  const [burst, setBurst] = useState<Burst>('none');
  const [nap, setNap] = useState(false);
  const [boop, setBoop] = useState<{ who: Member; spin: boolean } | null>(null);
  const burstT = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const boopT = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const boops = useRef(0);
  const workSince = useRef(0);
  const prevPhase = useRef(phase);
  const seenTick = useRef(sendTick);

  function fire(b: Burst, ms: number) {
    clearTimeout(burstT.current);
    setBurst(b);
    burstT.current = setTimeout(() => setBurst('none'), ms);
  }

  // wave when a message goes out (never on mount: seenTick starts at the current tick)
  useEffect(() => {
    if (sendTick === seenTick.current) return;
    seenTick.current = sendTick;
    fire('wave', WAVE_MS);
  }, [sendTick]);

  // cheer when a real turn finishes cleanly; replay is `rest` throughout, so it never cheers
  useEffect(() => {
    const was = prevPhase.current;
    if (was === phase) return;
    prevPhase.current = phase;
    if (phase === 'work' && was === 'rest') workSince.current = Date.now();
    if (phase === 'rest' && was === 'work') {
      const c = useStore.getState().chats[chatId];
      if (c && !c.error && Date.now() - workSince.current >= CHEER_MIN_WORK) fire('cheer', CHEER_MS);
    }
  }, [phase, chatId]);

  // nap after a long quiet spell; anything happening wakes the crew
  useEffect(() => {
    setNap(false);
    if (phase !== 'rest' || typing || burst !== 'none' || boop) return;
    const t = setTimeout(() => setNap(true), NAP_AFTER);
    return () => clearTimeout(t);
  }, [phase, typing, burst, boop]);

  useEffect(
    () => () => {
      clearTimeout(burstT.current);
      clearTimeout(boopT.current);
    },
    [],
  );

  function onBoop(who: Member) {
    if (boop) return;
    boops.current += 1;
    setBoop({ who, spin: boops.current % 5 === 0 });
    clearTimeout(boopT.current);
    boopT.current = setTimeout(() => setBoop(null), BOOP_MS);
  }

  return {
    phase,
    typing,
    nap,
    burst,
    boop,
    helpers: helperKey ? (helperKey.split(',') as RoboKind[]) : [],
    onBoop,
  };
}

/* ── casting: first match wins ─────────────────────────────────────────────── */

interface Pose {
  mood: RoboMood;
  act: RoboAct;
  look: RoboLook;
  hop?: 'hop' | 'spin';
}

const TOWARD_CHAT: Record<Member, RoboLook> = { pip: 'up-right', bolt: 'up-left', dot: 'left' };
const TOWARD_COMPOSER: Record<Member, RoboLook> = { pip: 'right', bolt: 'left', dot: 'down-left' };

function cast(who: Member, s: CrewState): Pose {
  if (s.boop?.who === who) return { mood: 'happy', act: 'none', look: 'ahead', hop: s.boop.spin ? 'spin' : 'hop' };
  if (s.burst === 'cheer') return { mood: 'happy', act: 'cheer', look: 'ahead', hop: 'hop' };
  if (s.burst === 'wave')
    return who === 'pip' ? { mood: 'happy', act: 'wave', look: 'ahead' } : { mood: 'idle', act: 'none', look: TOWARD_CHAT[who] };
  if (s.phase === 'ask') return { mood: 'idle', act: who === 'pip' ? 'raise' : 'none', look: TOWARD_CHAT[who] };
  if (s.phase === 'work') return { mood: who === 'bolt' ? 'thinking' : 'idle', act: 'none', look: TOWARD_CHAT[who] };
  if (s.typing) return { mood: 'idle', act: 'none', look: TOWARD_COMPOSER[who] };
  if (s.nap) return { mood: 'sleepy', act: 'none', look: 'ahead' };
  return { mood: 'idle', act: 'none', look: 'ahead' };
}

/** the peek strip: heads only — no acts, no `thinking` */
function peekCast(who: Member, s: CrewState): Pose {
  if (s.burst === 'cheer') return { mood: 'happy', act: 'none', look: 'ahead', hop: 'hop' };
  if (s.burst === 'wave')
    return who === 'pip' ? { mood: 'happy', act: 'none', look: 'ahead', hop: 'hop' } : { mood: 'idle', act: 'none', look: 'up' };
  if (s.phase === 'ask' || s.phase === 'work') return { mood: 'idle', act: 'none', look: 'up' };
  if (s.typing) return { mood: 'idle', act: 'none', look: 'down' };
  if (s.nap) return { mood: 'sleepy', act: 'none', look: 'ahead' };
  return { mood: 'idle', act: 'none', look: 'ahead' };
}

/** a pointer resting on a robot still scrolls the chat */
function forwardWheel(e: WheelEvent<HTMLElement>) {
  e.currentTarget
    .closest('.chat-stage')
    ?.querySelector('.scroll-fade-y')
    ?.scrollBy({ top: e.deltaMode === 1 ? e.deltaY * 16 : e.deltaY });
}

/* ── art (all aria-hidden; colours are tokens through `style`) ─────────────── */

const ink = 'hsl(var(--robo-ink))';
const filled = (token: string, w = 1.8): CSSProperties => ({
  fill: `hsl(var(${token}))`,
  stroke: ink,
  strokeWidth: w,
  strokeLinejoin: 'round',
  strokeLinecap: 'round',
});
const stroked = (color: string, w = 1.8): CSSProperties => ({
  fill: 'none',
  stroke: color,
  strokeWidth: w,
  strokeLinecap: 'round',
  strokeLinejoin: 'round',
});

function Gear() {
  return (
    <svg viewBox="0 0 32 32" width={24} height={24} aria-hidden>
      {Array.from({ length: 8 }, (_, k) => (
        <rect
          key={k}
          x="13.2"
          y="1.5"
          width="5.6"
          height="7"
          rx="1.4"
          transform={`rotate(${k * 45} 16 16)`}
          style={filled('--highlight', 2)}
        />
      ))}
      <circle cx="16" cy="16" r="10.2" style={filled('--highlight', 2)} />
      <circle cx="16" cy="16" r="3.6" style={{ fill: ink }} />
    </svg>
  );
}

function Sprout() {
  return (
    <svg viewBox="0 0 24 30" height={26} width={(26 * 24) / 30} aria-hidden>
      <path d="M12 15V8" style={stroked(ink)} />
      <path d="M12 10c-1-4-4.5-5-7-4.5 0 3.5 3 5.5 7 4.5z" style={filled('--room-3')} />
      <path d="M12 8c.5-3.5 3.5-5 6.5-4.5 0 3.5-2.5 5.5-6.5 4.5z" style={filled('--room-3')} />
      <path d="M6 18h12l-1.6 10H7.6z" style={filled('--room-1')} />
      <rect x="4.5" y="15" width="15" height="4" rx="1.5" style={filled('--room-1')} />
    </svg>
  );
}

function Zzz() {
  return (
    <svg className="scene-zzz" viewBox="0 0 24 24" width={20} height={20} aria-hidden>
      <path d="M4 14h6l-6 7h6M13 4h5l-5 6h5" style={stroked('hsl(var(--muted-foreground))')} />
    </svg>
  );
}

function Spark({ style }: { style: CSSProperties }) {
  return (
    <svg className="scene-spark" viewBox="0 0 20 20" width={14} height={14} style={style} aria-hidden>
      <path d="M10 1q1.2 7.8 9 9-7.8 1.2-9 9-1.2-7.8-9-9 7.8-1.2 9-9z" style={{ fill: 'hsl(var(--highlight))' }} />
    </svg>
  );
}

const STAR = 'M0 -5Q.6 -.6 5 0Q.6 .6 0 5Q-.6 .6 -5 0Q-.6 -.6 0 -5Z';
const STARS = ['translate(49 12) scale(.8)', 'translate(46 44) scale(.55)', 'translate(6 46) scale(.6)'];

function Night() {
  return (
    <svg className="scene-night" viewBox="0 0 56 56" width={56} height={56} aria-hidden>
      <path
        transform="translate(4 4)"
        d="M24.07 8A16 16 0 1 0 39.16 29.12A13 13 0 1 1 24.07 8Z"
        style={{ fill: 'hsl(var(--highlight))' }}
      />
      {STARS.map((t) => (
        <path key={t} transform={t} d={STAR} style={{ fill: 'hsl(var(--foreground))' }} />
      ))}
    </svg>
  );
}

function Day() {
  return (
    <svg className="scene-day" viewBox="0 0 56 56" width={56} height={56} aria-hidden>
      <circle cx="30" cy="22" r="9" style={{ fill: 'hsl(var(--highlight))' }} />
      <path
        d="M30 5v4M30 35v4M13 22h4M43 22h4M18 10l2.8 2.8M39.2 31.2L42 34M42 10l-2.8 2.8M20.8 31.2L18 34"
        style={stroked('hsl(var(--highlight))', 2.4)}
      />
      <g style={{ fill: 'hsl(var(--primary))', opacity: 0.35 }}>
        <circle cx="16" cy="40" r="6" />
        <circle cx="25" cy="36" r="8" />
        <circle cx="34" cy="41" r="6" />
        <rect x="10" y="40" width="30" height="7" rx="3.5" />
      </g>
    </svg>
  );
}

/* ── layers ────────────────────────────────────────────────────────────────── */

const NAME: Record<Member, string> = { pip: 'Pip', bolt: 'Bolt', dot: 'Dot' };
const BLINK: Record<Member, string> = { pip: '0s', bolt: '-2.3s', dot: '-4.1s' };
const HOP: Record<Member, string> = { pip: '0ms', bolt: '90ms', dot: '180ms' };
const MEMBERS: Member[] = ['pip', 'bolt', 'dot'];

/** pattern (the whole stage) + sky (right gutter), painted at z-index -1 behind the pane */
function SceneBack({ sky }: { sky: boolean }) {
  return (
    <div className="scene scene-back" aria-hidden>
      <div className="scene-field">
        <div className="scene-pattern" />
      </div>
      {sky && (
        <div className="scene-slot scene-slot-r">
          <div className="scene-sky">
            <Night />
            <Day />
          </div>
        </div>
      )}
    </div>
  );
}

function Bot({ who, shelf = false, s, children }: { who: Member; shelf?: boolean; s: CrewState; children?: ReactNode }) {
  const c = cast(who, s);
  return (
    <button
      type="button"
      className={shelf ? 'scene-bot scene-bot-shelf' : 'scene-bot'}
      data-hop={c.hop}
      style={{ '--blink-delay': BLINK[who], '--hop-delay': HOP[who] } as CSSProperties}
      aria-label={`Say hi to ${NAME[who]}`}
      onClick={() => s.onBoop(who)}
      onWheel={forwardWheel}
    >
      <Robo kind={who} full mood={c.mood} act={c.act} look={c.look} size={96} />
      {children}
    </button>
  );
}

function Crew({ chatId, tier, typing, sendTick, motion }: SceneProps & { motion: boolean }) {
  const s = useCrew(chatId, typing, sendTick);
  // the nap pose, as cast — so a Zzz never outlives the nap by a frame
  const asleep = cast('pip', s).mood === 'sleepy';
  const sparks = s.burst === 'cheer' && (
    <>
      <Spark style={{ left: -8, top: 6 }} />
      <Spark style={{ right: -8, top: -2, animationDelay: '120ms' }} />
    </>
  );
  return (
    <div
      className="scene scene-crew"
      role="group"
      aria-label="The robot crew"
      data-tier={tier}
      data-phase={s.phase}
      data-motion={motion ? 'on' : 'off'}
      data-nap={s.nap || undefined}
    >
      <div className="scene-slot scene-slot-l">
        <div className="scene-shelf" aria-hidden>
          <div className="scene-shelf-items">
            <Sprout />
            {s.helpers.map((k, i) => (
              <span key={i} className="scene-helper animate-in fade-in-0 zoom-in-75 motion-base">
                <Robo kind={k} size={26} mood="thinking" />
              </span>
            ))}
          </div>
        </div>
        <Bot who="pip" s={s}>
          {s.phase === 'ask' && s.burst === 'none' && !s.boop && (
            <span className="scene-bubble" aria-hidden>
              <Question size={15} weight="bold" />
            </span>
          )}
          {asleep && <Zzz />}
          {sparks}
        </Bot>
      </div>
      <div className="scene-slot scene-slot-r">
        <div className="scene-shelf">
          <div className="scene-shelf-items scene-shelf-center">
            <Bot who="dot" shelf s={s}>
              {asleep && <Zzz />}
            </Bot>
          </div>
        </div>
        <span className="scene-gear" aria-hidden>
          <Gear />
        </span>
        <Bot who="bolt" s={s}>
          {sparks}
        </Bot>
      </div>
      <button
        type="button"
        className="scene-pause"
        aria-pressed={!motion}
        aria-label={motion ? 'Pause the robot crew' : 'Let the robot crew move'}
        title={motion ? 'Pause the robot crew' : 'Let the robot crew move'}
        onClick={() => setAppearance({ sceneMotion: !motion })}
      >
        {motion ? <Pause size={12} weight="fill" /> : <Play size={12} weight="fill" />}
      </button>
    </div>
  );
}

function Peek({ chatId, typing, sendTick, motion }: SceneProps & { motion: boolean }) {
  const s = useCrew(chatId, typing, sendTick);
  return (
    <div className="scene scene-peek" aria-hidden data-motion={motion ? 'on' : 'off'}>
      {MEMBERS.map((who) => {
        const c = peekCast(who, s);
        return (
          <span key={who} data-hop={c.hop} style={{ '--hop-delay': HOP[who] } as CSSProperties}>
            <Robo kind={who} size={32} mood={c.mood} look={c.look} />
          </span>
        );
      })}
    </div>
  );
}

/** The stage's last child: the backdrop at every tier, the gutter crew on gutter / wide. */
export const ChatScene = memo(function ChatScene(p: SceneProps) {
  const { scene, sceneMotion } = useAppearance();
  if (scene === 'off') return null;
  const gutters = p.tier !== 'peek';
  return (
    <>
      <SceneBack sky={gutters} />
      {scene === 'crew' && gutters && <Crew {...p} motion={sceneMotion} />}
    </>
  );
});

/** The narrow-pane crew: three heads over the composer (peek tier, `crew` scene only). */
export const ScenePeek = memo(function ScenePeek(p: SceneProps) {
  const { scene, sceneMotion } = useAppearance();
  if (scene !== 'crew' || p.tier !== 'peek') return null;
  return <Peek {...p} motion={sceneMotion} />;
});
