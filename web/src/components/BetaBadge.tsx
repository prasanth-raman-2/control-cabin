import { Badge } from '@/components/ui/badge';
import { cn } from '@/lib/utils';

/**
 * B3: the "beta" pill was inline-duplicated four times across BrowserTab and
 * SettingsPage. One component, one look — and the §13 contrast bump
 * (bg-highlight/15 behind text-highlight) now lands everywhere at once.
 */
export default function BetaBadge({ className }: { className?: string }) {
  return (
    <Badge
      variant="outline"
      className={cn('border-highlight/50 bg-highlight/15 px-1.5 py-0 text-[10px] text-highlight', className)}
    >
      beta
    </Badge>
  );
}
