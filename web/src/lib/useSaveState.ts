import { useCallback, useEffect, useRef, useState } from 'react';

export type SaveState = 'idle' | 'saving' | 'saved';

/**
 * G2: one save-feedback machine for every editor in the app —
 * idle → saving (spinner) → saved (check + "Saved", 2s) → idle.
 *
 * `run` never rethrows: the action itself owns error reporting (a status line,
 * an Alert, a store flag). It only has to *throw* so the hook knows the save
 * failed and drops straight back to idle instead of claiming success.
 */
export function useSaveState(savedMs = 2000): { state: SaveState; run: (action: () => unknown) => Promise<boolean> } {
  const [state, setState] = useState<SaveState>('idle');
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const alive = useRef(true);

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      if (timer.current) clearTimeout(timer.current);
    };
  }, []);

  const run = useCallback(
    async (action: () => unknown): Promise<boolean> => {
      if (timer.current) {
        clearTimeout(timer.current);
        timer.current = null;
      }
      setState('saving');
      try {
        await action();
      } catch {
        if (alive.current) setState('idle');
        return false;
      }
      if (!alive.current) return true;
      setState('saved');
      timer.current = setTimeout(() => {
        if (alive.current) setState('idle');
      }, savedMs);
      return true;
    },
    [savedMs],
  );

  return { state, run };
}
