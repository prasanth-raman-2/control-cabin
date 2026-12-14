import type { ReactNode } from 'react';
import { cn } from '@/lib/utils';

/**
 * X3: one shape for "there is nothing here" — icon (20 in a list cell, 32 for a
 * whole pane), serif heading, one muted sentence, at most one action.
 */
export default function EmptyState({
  icon,
  title,
  children,
  action,
  compact = false,
  className,
}: {
  icon?: ReactNode;
  title: string;
  children?: ReactNode;
  action?: ReactNode;
  /** List cells and narrow columns: tighter padding, smaller heading. */
  compact?: boolean;
  className?: string;
}) {
  return (
    <div
      className={cn(
        'flex flex-col items-center gap-2 text-center',
        compact ? 'px-3 py-6' : 'px-4 py-10',
        className,
      )}
    >
      {icon && <span className="text-muted-foreground/60">{icon}</span>}
      <div className={cn('serif text-muted-foreground', compact ? 'text-sm' : 'text-xl')}>{title}</div>
      {children && <p className="max-w-sm text-sm text-muted-foreground">{children}</p>}
      {action}
    </div>
  );
}
