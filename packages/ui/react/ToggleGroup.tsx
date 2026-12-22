// shadcn/ui's ToggleGroup (Radix), as a compound component: one choice among buttons, as radios with
// a roving focus (the arrow keys move between them, Tab leaves the group).

import { ToggleGroup as ToggleGroupPrimitive } from 'radix-ui';
import { createContext, use, type ComponentProps } from 'react';

import { cn } from './cn.ts';
import { SEGMENT } from './segment.ts';

/** segmented: a connected row of buttons; plain: the look comes from the caller. */
type Variant = 'plain' | 'segmented';

const VariantContext = createContext<Variant>('plain');

type RootProps = ComponentProps<typeof ToggleGroupPrimitive.Root> & { variant?: Variant };
type ItemProps = ComponentProps<typeof ToggleGroupPrimitive.Item>;

// NOTE: segmented has no style: the report's stylesheet restyles the row by this name. It goes when that is converted to
// utilities.
const ToggleGroupRoot = ({ variant = 'plain', className, ...props }: RootProps) => (
  <VariantContext value={variant}>
    <ToggleGroupPrimitive.Root
      data-slot="toggle-group"
      className={cn(variant === 'segmented' && 'segmented inline-flex gap-0.75', className)}
      {...props}
    />
  </VariantContext>
);

const ToggleGroupItem = ({ className, ...props }: ItemProps) => (
  <ToggleGroupPrimitive.Item
    data-slot="toggle-group-item"
    className={cn(
      use(VariantContext) === 'segmented' && [
        SEGMENT,
        'first:rounded-s-[22px] last:rounded-e-[22px]',
        // A pressed button pushes its neighbors aside.
        'active:grow-[1.6] active:px-6',
      ],
      className,
    )}
    {...props}
  />
);

export const ToggleGroup = Object.assign(ToggleGroupRoot, { Item: ToggleGroupItem });
