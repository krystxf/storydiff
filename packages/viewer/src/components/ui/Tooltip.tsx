// shadcn/ui's Tooltip (Radix), as a compound component and restyled: an inverse-surface label under
// its control, which flips above when there is no room.

import * as TooltipPrimitive from '@radix-ui/react-tooltip';
import type { ComponentProps } from 'react';

import { cn } from '../../lib/utils.ts';

type ProviderProps = ComponentProps<typeof TooltipPrimitive.Provider>;
type ContentProps = ComponentProps<typeof TooltipPrimitive.Content>;

/** One for the page: 350 ms to show, no skipping that delay from one control to the next, and the tip closes
 *  as soon as the pointer leaves its control (it is never hovered itself). */
export const TooltipProvider = (props: ProviderProps) => (
  <TooltipPrimitive.Provider delayDuration={350} skipDelayDuration={0} disableHoverableContent {...props} />
);

const TooltipContent = ({ className, sideOffset = 8, ...props }: ContentProps) => (
  <TooltipPrimitive.Portal>
    <TooltipPrimitive.Content
      data-slot="tooltip-content"
      side="bottom"
      sideOffset={sideOffset}
      collisionPadding={8}
      className={cn(
        'pointer-events-none z-30 max-w-[min(320px,calc(100vw-16px))] rounded-md px-2.5 py-1.5',
        'bg-on-surface font-sans text-[12.5px]/[1.4] font-medium text-surface',
        'motion-safe:animate-[tip-in_0.12s_var(--fade)]',
        // NOTE: no exit animation, so it goes at once: Radix keeps closing content (and its Escape key) until the
        // running animation ends, and a dialog opened from the tip's control would lose its first Escape to it.
        'data-[state=closed]:animate-none',
        className,
      )}
      {...props}
    />
  </TooltipPrimitive.Portal>
);

type RootProps = ComponentProps<typeof TooltipPrimitive.Root>;

// NOTE: a wrapper, so that the subcomponents are not assigned onto Radix's own export.
const TooltipRoot = (props: RootProps) => <TooltipPrimitive.Root {...props} />;

export const Tooltip = Object.assign(TooltipRoot, { Trigger: TooltipPrimitive.Trigger, Content: TooltipContent });
