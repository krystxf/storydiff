// shadcn/ui's ToggleGroup (Radix), as a compound component: one choice among buttons, as radios with
// a roving focus (the arrow keys move between them, Tab leaves the group).

import type { VariantProps } from 'class-variance-authority';
import { ToggleGroup as ToggleGroupPrimitive } from 'radix-ui';
import { createContext, use, type ComponentProps } from 'react';

import { cn } from './cn.ts';
import { toggleVariants } from './Toggle.tsx';

type Variants = VariantProps<typeof toggleVariants>;
type RootProps = ComponentProps<typeof ToggleGroupPrimitive.Root> & Variants;
type ItemProps = ComponentProps<typeof ToggleGroupPrimitive.Item>;

/** The group's look is its items' too. */
const VariantContext = createContext<Variants['variant']>('default');

// NOTE: segmented has no style: the report's stylesheet restyles the row by this name. It goes when that is converted to
// utilities.
const ToggleGroupRoot = ({ variant = 'default', className, ...props }: RootProps) => (
  <VariantContext value={variant}>
    <ToggleGroupPrimitive.Root
      data-slot="toggle-group"
      data-variant={variant}
      className={cn(variant !== 'plain' && 'inline-flex gap-0.75', variant === 'segmented' && 'segmented', className)}
      {...props}
    />
  </VariantContext>
);

const ToggleGroupItem = ({ className, ...props }: ItemProps) => {
  const variant = use(VariantContext);
  return (
    <ToggleGroupPrimitive.Item
      data-slot="toggle-group-item"
      data-variant={variant}
      className={cn(toggleVariants({ variant }), className)}
      {...props}
    />
  );
};

export const ToggleGroup = Object.assign(ToggleGroupRoot, { Item: ToggleGroupItem });
