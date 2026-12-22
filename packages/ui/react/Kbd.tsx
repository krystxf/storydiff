// shadcn/ui's Kbd and KbdGroup, restyled, the keys in two sizes.

import { cva, type VariantProps } from 'class-variance-authority';
import type { ComponentProps } from 'react';

import { cn } from './cn.ts';

const kbdVariants = cva('font-medium', {
  variants: {
    /** small: in the report's controls, which can tint it, and in a tooltip; large: in the text of a page. */
    size: {
      small: cn(
        'rounded-xs bg-surface-highest px-1.5 py-1 font-mono text-[11px]/none text-on-surface-variant normal-nums',
        'in-data-[slot=tooltip-content]:bg-surface/18 in-data-[slot=tooltip-content]:py-px',
        'in-data-[slot=tooltip-content]:text-[11.5px]/[1.4] in-data-[slot=tooltip-content]:text-inherit',
      ),
      large: 'rounded-sm bg-surface px-2 py-0.75 text-key text-on-surface',
    },
  },
  defaultVariants: { size: 'small' },
});

type Props = ComponentProps<'kbd'> & VariantProps<typeof kbdVariants>;

/** A key to press, as a chip. */
export const Kbd = ({ size, className, ...props }: Props) => (
  <kbd data-slot="kbd" className={cn(kbdVariants({ size }), className)} {...props} />
);

/** Keys that belong together, close to each other. */
export const KbdGroup = ({ className, ...props }: ComponentProps<'kbd'>) => (
  <kbd data-slot="kbd-group" className={cn('inline-flex items-center gap-1', className)} {...props} />
);
