// shadcn/ui's Select (Radix), as a compound component and restyled: a pill that turns tonal while
// open, over a rounded menu whose options round off under the pointer and show a check by the
// chosen one.

import { cn } from 'cn';
import { Select as SelectPrimitive } from 'radix-ui';
import type { ComponentProps, KeyboardEvent } from 'react';

import { ChevronDownIcon } from './Icons.tsx';

type TriggerProps = ComponentProps<typeof SelectPrimitive.Trigger>;
type ContentProps = ComponentProps<typeof SelectPrimitive.Content> & { viewportId?: string };
type ItemProps = ComponentProps<typeof SelectPrimitive.Item>;

const SelectTrigger = ({ className, children, ...props }: TriggerProps) => (
  <SelectPrimitive.Trigger
    data-slot="select-trigger"
    className={cn(
      'inline-flex h-11 items-center gap-2 rounded-[22px] border-0 pr-3.5 pl-[18px] font-semibold whitespace-nowrap',
      'bg-surface-high text-on-surface',
      'not-aria-expanded:hover:bg-surface-highest',
      'aria-expanded:bg-secondary-container aria-expanded:text-on-secondary-container',
      '[&_svg]:size-3.5 [&_svg]:line-icon',
      'aria-expanded:[&_svg]:rotate-180',
      'motion-safe:transition-fade motion-safe:[&_svg]:transition-fade',
      className,
    )}
    {...props}
  >
    {children}
    <SelectPrimitive.Icon asChild>
      <ChevronDownIcon />
    </SelectPrimitive.Icon>
  </SelectPrimitive.Trigger>
);

const MOVES: Readonly<Record<string, (at: number, count: number) => number>> = {
  ArrowDown: (at, count) => (at + 1) % count,
  ArrowUp: (at, count) => (at - 1 + count) % count,
  Home: () => 0,
  End: (_at, count) => count - 1,
};

/** NOTE: the arrows, Home and End move at once, round the ends. (Radix moves the focus a moment later, so an
 *  Enter pressed right after an arrow would still choose the option the arrow left.) */
const handleContentKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
  const move = MOVES[event.key];
  if (!move || event.altKey || event.ctrlKey || event.metaKey) return;
  const options = [...event.currentTarget.querySelectorAll<HTMLElement>('[role="option"]:not([data-disabled])')];
  if (!options.length) return;
  event.preventDefault();
  const at = options.findIndex((option) => option === document.activeElement);
  options[move(at < 0 ? 0 : at, options.length)]?.focus({ preventScroll: true });
};

const SelectContent = ({ className, children, viewportId, ...props }: ContentProps) => (
  <SelectPrimitive.Portal>
    <SelectPrimitive.Content
      data-slot="select-content"
      position="popper"
      side="bottom"
      align="start"
      sideOffset={6}
      className={cn(
        'z-20 min-w-[max(var(--radix-select-trigger-width),168px)] rounded-lg p-1.5 outline-none',
        'bg-surface-highest text-on-surface shadow-[0_12px_32px_rgb(0_0_0/0.32)]',
        className,
      )}
      onKeyDown={handleContentKeyDown}
      {...props}
    >
      <SelectPrimitive.Viewport id={viewportId}>{children}</SelectPrimitive.Viewport>
    </SelectPrimitive.Content>
  </SelectPrimitive.Portal>
);

const SelectItem = ({ className, children, ...props }: ItemProps) => (
  <SelectPrimitive.Item
    data-slot="select-item"
    className={cn(
      'flex min-h-10 cursor-pointer items-center gap-2.5 rounded-[10px] pr-4 pl-3 font-medium whitespace-nowrap outline-none select-none',
      'data-highlighted:rounded-lg data-highlighted:bg-secondary-container data-highlighted:text-on-secondary-container',
      'data-[state=checked]:font-semibold',
      'motion-safe:transition-fade',
      className,
    )}
    {...props}
  >
    <span
      className={cn(
        'size-3.5 flex-none',
        'in-data-[state=checked]:bg-current in-data-[state=checked]:[clip-path:polygon(14%_52%,0_66%,38%_100%,100%_24%,86%_10%,38%_72%)]',
      )}
      aria-hidden="true"
    />
    <SelectPrimitive.ItemText>{children}</SelectPrimitive.ItemText>
  </SelectPrimitive.Item>
);

type RootProps = ComponentProps<typeof SelectPrimitive.Root>;

// NOTE: a wrapper, so that the subcomponents are not assigned onto Radix's own export.
const SelectRoot = (props: RootProps) => <SelectPrimitive.Root {...props} />;

const SelectValue = (props: ComponentProps<typeof SelectPrimitive.Value>) => <SelectPrimitive.Value data-slot="select-value" {...props} />;

export const Select = Object.assign(SelectRoot, {
  Trigger: SelectTrigger,
  Value: SelectValue,
  Content: SelectContent,
  Item: SelectItem,
});
