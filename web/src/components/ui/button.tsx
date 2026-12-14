import * as React from 'react';
import { Slot } from '@radix-ui/react-slot';
import { cva, type VariantProps } from 'class-variance-authority';

import { cn } from '@/lib/utils';

/**
 * D3 interaction-state matrix — one definition, applied everywhere:
 *   hover    → background shift (per variant)
 *   active   → `active:scale-[0.98]` (buttons only; rows/chips use hover bg alone)
 *   focus    → the existing ring
 *   disabled → 40% opacity, `not-allowed` cursor, no hover response
 *
 * Note: `disabled:pointer-events-none` is deliberately NOT used — it makes the
 * browser skip the element entirely, so `cursor: not-allowed` would never show
 * (D2's AC). The native `disabled` attribute already blocks clicks; the
 * `disabled:hover:*` pairs below out-specify the plain `hover:*` ones.
 */
const buttonVariants = cva(
  "inline-flex shrink-0 items-center justify-center gap-2 whitespace-nowrap rounded-md text-sm font-medium outline-none transition duration-[var(--motion-fast)] ease-[var(--motion-ease)] focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-40 disabled:shadow-none disabled:active:scale-100 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
  {
    variants: {
      variant: {
        default: 'bg-primary text-primary-foreground shadow-xs hover:bg-primary/90 disabled:hover:bg-primary',
        destructive:
          'bg-destructive/80 text-destructive-foreground shadow-xs hover:bg-destructive disabled:hover:bg-destructive/80',
        outline:
          'border border-input bg-background shadow-xs hover:bg-accent hover:text-accent-foreground disabled:hover:bg-background disabled:hover:text-foreground',
        secondary:
          'bg-secondary text-secondary-foreground shadow-xs hover:bg-accent hover:text-accent-foreground disabled:hover:bg-secondary disabled:hover:text-secondary-foreground',
        ghost:
          'text-muted-foreground hover:bg-accent hover:text-accent-foreground disabled:hover:bg-transparent disabled:hover:text-muted-foreground',
        link: 'text-primary underline-offset-4 hover:underline disabled:hover:no-underline',
      },
      size: {
        default: 'h-9 px-4 py-2 has-[>svg]:px-3',
        sm: 'h-8 gap-1.5 rounded-md px-3 has-[>svg]:px-2.5',
        xs: 'h-7 gap-1.5 rounded-md px-2 text-xs has-[>svg]:px-2',
        lg: 'h-10 rounded-md px-6 has-[>svg]:px-4',
        icon: 'size-9',
        'icon-sm': 'size-7',
        'icon-xs': 'size-6 rounded-sm',
      },
    },
    defaultVariants: {
      variant: 'default',
      size: 'default',
    },
  },
);

function Button({
  className,
  variant,
  size,
  asChild = false,
  ...props
}: React.ComponentProps<'button'> &
  VariantProps<typeof buttonVariants> & {
    asChild?: boolean;
  }) {
  const Comp = asChild ? Slot : 'button';
  return <Comp data-slot="button" className={cn(buttonVariants({ variant, size, className }))} {...props} />;
}

export { Button, buttonVariants };
