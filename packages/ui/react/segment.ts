import { cn } from './cn.ts';

/** One of a connected row: neighbors share small inner corners, and the chosen one is a pill. The items of a segmented
 *  ToggleGroup and the links of site/SegmentedNav.tsx look like this. The row's outer corners are the user's to round:
 *  what is first in it is a button there, and a list item here. */
export const SEGMENT = cn(
  'h-11 flex-auto rounded-sm border-0 px-4.5 py-0 font-medium whitespace-nowrap',
  'bg-surface-high text-on-surface-variant',
  'hover-any:bg-surface-highest hover-any:text-on-surface',
  'active:rounded-xs',
  'chosen:rounded-[22px] chosen:bg-primary chosen:font-semibold chosen:text-on-primary chosen:active:rounded-xs',
  // Under the pointer too: said again with more weight, so that it holds whatever the order of the variants.
  'chosen:hover-any:bg-primary chosen:hover-any:text-on-primary',
  'motion-safe:transition-pill',
);
