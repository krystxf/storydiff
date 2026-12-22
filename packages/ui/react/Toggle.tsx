// shadcn/ui's Toggle (Radix), restyled: an IconButton with aria-pressed, filled while it is on.

import { cva, type VariantProps } from 'class-variance-authority';
import { Toggle as TogglePrimitive } from 'radix-ui';
import type { ComponentProps } from 'react';

import { buttonVariants } from './Button.tsx';
import { cn } from './cn.ts';
import { SEGMENT } from './segment.ts';

// NOTE: by aria-pressed and aria-checked (chosen), not by Radix's data-state: a Tooltip's trigger puts its own on the button.
export const toggleVariants = cva('', {
  variants: {
    /** default: an icon; segmented: a label in a connected row; plain: the look comes from the caller. */
    variant: {
      default: cn(
        buttonVariants({ variant: 'surface', size: 'icon' }),
        'chosen:rounded-[22px] chosen:bg-primary chosen:text-on-primary',
        // Off by aria-disabled it does not react to the pointer, be it on or not.
        'chosen:hover-enabled:bg-primary-hover',
      ),
      segmented: cn(
        SEGMENT,
        'first:rounded-s-[22px] last:rounded-e-[22px]',
        // A pressed button pushes its neighbors aside.
        'active:grow-[1.6] active:px-6',
      ),
      plain: '',
    },
  },
  defaultVariants: { variant: 'default' },
});

type Props = ComponentProps<typeof TogglePrimitive.Root> & VariantProps<typeof toggleVariants>;

export const Toggle = ({ variant = 'default', className, ...props }: Props) => (
  <TogglePrimitive.Root data-slot="toggle" data-variant={variant} className={cn(toggleVariants({ variant }), className)} {...props} />
);
