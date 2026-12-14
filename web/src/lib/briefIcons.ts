import {
  Airplane, Bank, Books, Brain, Bug, Buildings, ChartLine, CloudArrowUp, CloudRain, Code,
  Compass, Confetti, Cpu, CurrencyDollar, Database, Fire, Flask, Globe, GraduationCap, Handshake,
  Lightning, Lock, MapPin, Megaphone, Newspaper, Package, Robot, Rocket, Scales, ShieldCheck,
  Sparkle, Sun, Target, Train, TrendDown, TrendUp, Trophy, Wind, Wrench,
  type Icon,
} from '@phosphor-icons/react';

/**
 * The icons the briefing may use, by name.
 *
 * The model picks a name from the server's allowlist and this maps it to a real
 * component — an allowlist on both ends, because a hallucinated name would
 * otherwise render as nothing and the design system says Phosphor, not emoji.
 */
const ICONS: Record<string, Icon> = {
  Airplane, Bank, Books, Brain, Bug, Buildings, ChartLine, CloudArrowUp, CloudRain, Code,
  Compass, Confetti, Cpu, CurrencyDollar, Database, Fire, Flask, Globe, GraduationCap, Handshake,
  Lightning, Lock, MapPin, Megaphone, Newspaper, Package, Robot, Rocket, Scales, ShieldCheck,
  Sparkle, Sun, Target, Train, TrendDown, TrendUp, Trophy, Wind, Wrench,
  // the server's list names this one with an Icon suffix; both spellings resolve
  CircuitryIcon: Cpu,
};

export function briefIcon(name: string | undefined, fallback: Icon = Sparkle): Icon {
  return (name && ICONS[name]) || fallback;
}
