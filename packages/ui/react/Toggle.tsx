// shadcn/ui's Toggle (Radix), restyled: an IconButton with aria-pressed, filled while it is on.

import { Toggle as TogglePrimitive } from 'radix-ui';
import type { ComponentProps } from 'react';

import { buttonVariants } from './Button.tsx';
import { cn } from './cn.ts';

type Props = ComponentProps<typeof TogglePrimitive.Root>;

export const Toggle = ({ className, ...props }: Props) => (
  <TogglePrimitive.Root
    data-slot="toggle"
    className={cn(
      buttonVariants({ variant: 'surface', size: 'icon' }),
      'aria-pressed:rounded-[22px] aria-pressed:bg-primary aria-pressed:text-on-primary',
      'aria-pressed:hover-enabled:bg-primary-hover',
      className,
    )}
    {...props}
  />
);
