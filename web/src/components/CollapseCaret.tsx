import { CaretRight } from '@phosphor-icons/react';
import { cn } from '@/lib/utils';

/**
 * M4: there used to be three different collapse carets (CaretDown/CaretRight
 * swaps at 10px, 11px and 12px). One caret now, rotating 90° when the section
 * opens — used by ToolCard, Thinking, HarnessNote and the sidebar project rows.
 */
export default function CollapseCaret({ open, className }: { open: boolean; className?: string }) {
  return (
    <CaretRight
      size={12}
      weight="bold"
      aria-hidden
      className={cn(
        'shrink-0 transition-transform duration-[var(--motion-fast)] ease-[var(--motion-ease)]',
        open && 'rotate-90',
        className,
      )}
    />
  );
}
