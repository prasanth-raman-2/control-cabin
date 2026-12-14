import { useEffect, useState } from 'react';

/**
 * §14: the responsive rules that need JS (a panel that stops being a column and
 * becomes an overlay, a sidebar that stops pushing and starts covering) all key
 * off the same Tailwind breakpoints the CSS uses.
 */
export const BREAKPOINTS = {
  sm: '(min-width: 640px)',
  md: '(min-width: 768px)',
  lg: '(min-width: 1024px)',
  /** not a width at all: "this is a finger, not a mouse" (phones, tablets, the iPad) */
  touch: '(pointer: coarse)',
} as const;

export function matches(query: string): boolean {
  return typeof window !== 'undefined' && typeof window.matchMedia === 'function'
    ? window.matchMedia(query).matches
    : true;
}

/** True while the query matches. Reads synchronously on first render. */
export function useMediaQuery(query: string): boolean {
  const [on, setOn] = useState(() => matches(query));

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const mql = window.matchMedia(query);
    const onChange = () => setOn(mql.matches);
    onChange();
    mql.addEventListener('change', onChange);
    return () => mql.removeEventListener('change', onChange);
  }, [query]);

  return on;
}
