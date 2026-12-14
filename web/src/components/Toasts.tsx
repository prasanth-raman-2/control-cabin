import { useEffect } from 'react';
import { CheckCircle, WarningCircle, X } from '@phosphor-icons/react';
import { useStore } from '../store';
import { cn } from '@/lib/utils';

/**
 * Save feedback, in one place.
 *
 * Every mutation that a person deliberately triggers says so — a silent save is
 * indistinguishable from a save that did not happen. Errors stay until
 * dismissed; confirmations leave on their own.
 */
export default function Toasts() {
  const toasts = useStore((s) => s.toasts);
  const dismiss = useStore((s) => s.dismissToast);

  return (
    <div
      className="pointer-events-none fixed inset-x-0 bottom-0 z-[100] flex flex-col items-center gap-2 px-4 pb-4 safe-b"
      role="status"
      aria-live="polite"
    >
      {toasts.map((t) => (
        <Toast key={t.id} id={t.id} kind={t.kind} text={t.text} onDismiss={dismiss} />
      ))}
    </div>
  );
}

function Toast({
  id,
  kind,
  text,
  onDismiss,
}: {
  id: number;
  kind: 'done' | 'error';
  text: string;
  onDismiss: (id: number) => void;
}) {
  useEffect(() => {
    if (kind === 'error') return;   // a failure waits to be read
    const t = setTimeout(() => onDismiss(id), 2600);
    return () => clearTimeout(t);
  }, [id, kind, onDismiss]);

  return (
    <div
      className={cn(
        'animate-in fade-in-0 slide-in-from-bottom-2 motion-fast pointer-events-auto flex max-w-[min(28rem,92vw)] items-center gap-2.5 rounded-full border py-2 pr-2 pl-4 text-sm shadow-lg',
        kind === 'error' ? 'border-destructive/40 bg-card text-foreground' : 'border-primary/40 bg-card text-foreground',
      )}
    >
      {kind === 'error' ? (
        <WarningCircle size={16} weight="fill" className="shrink-0 text-destructive" />
      ) : (
        <CheckCircle size={16} weight="fill" className="shrink-0 text-primary" />
      )}
      <span className="min-w-0 flex-1">{text}</span>
      <button
        onClick={() => onDismiss(id)}
        aria-label="Dismiss"
        className="grid size-6 shrink-0 place-items-center rounded-full text-muted-foreground hover:text-foreground touch:size-8"
      >
        <X size={12} />
      </button>
    </div>
  );
}
