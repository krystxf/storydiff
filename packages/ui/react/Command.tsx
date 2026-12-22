// shadcn/ui's Command (cmdk), as a compound component and restyled as the report's command menu: a
// large search field, grouped commands with a shape each, and a line of key hints under them. The filtering is
// the caller's (shouldFilter is off): cmdk keeps the keyboard, the selection and the scrolling.

import { Command as CommandPrimitive } from 'cmdk';
import type { ComponentProps } from 'react';

import { cn } from './cn.ts';
import { Shape } from './Shape.tsx';

type RootProps = ComponentProps<typeof CommandPrimitive>;
type InputProps = ComponentProps<typeof CommandPrimitive.Input>;
type ListProps = ComponentProps<typeof CommandPrimitive.List>;
type EmptyProps = ComponentProps<typeof CommandPrimitive.Empty>;
type GroupProps = ComponentProps<typeof CommandPrimitive.Group>;
type ItemProps = ComponentProps<typeof CommandPrimitive.Item>;
type ItemShapeProps = Omit<ComponentProps<typeof Shape>, 'shape' | 'isMorphing'>;

const CommandRoot = ({ className, ...props }: RootProps) => (
  <CommandPrimitive
    data-slot="command"
    shouldFilter={false}
    loop
    className={cn('flex min-h-0 flex-1 flex-col outline-none', className)}
    {...props}
  />
);

const CommandInput = ({ className, ...props }: InputProps) => (
  <CommandPrimitive.Input
    data-slot="command-input"
    className={cn(
      'h-[68px] flex-none border-0 bg-transparent px-7 text-[18px] outline-none placeholder:text-on-surface-variant',
      className,
    )}
    {...props}
  />
);

const CommandList = ({ className, ...props }: ListProps) => (
  <CommandPrimitive.List
    data-slot="command-list"
    className={cn(
      'min-h-0 flex-1 overflow-y-auto px-2.5 pb-1.5',
      '[scrollbar-width:thin] [scrollbar-color:var(--outline-variant)_transparent]',
      className,
    )}
    {...props}
  />
);

const CommandEmpty = ({ className, ...props }: EmptyProps) => (
  <CommandPrimitive.Empty
    data-slot="command-empty"
    className={cn('px-2.5 py-7 text-center text-on-surface-variant', className)}
    {...props}
  />
);

const CommandGroup = ({ className, ...props }: GroupProps) => (
  <CommandPrimitive.Group
    data-slot="command-group"
    className={cn(
      '**:[[cmdk-group-heading]]:px-4.5 **:[[cmdk-group-heading]]:pt-3 **:[[cmdk-group-heading]]:pb-1.5',
      '**:[[cmdk-group-heading]]:text-key **:[[cmdk-group-heading]]:font-semibold **:[[cmdk-group-heading]]:text-primary',
      className,
    )}
    {...props}
  />
);

/** One command: a CommandItemShape, a CommandItemLabel and, at its end, a CommandShortcut. */
const CommandItem = ({ className, ...props }: ItemProps) => (
  <CommandPrimitive.Item
    data-slot="command-item"
    className={cn(
      'flex min-h-12 cursor-pointer items-center gap-3.5 rounded-md px-[18px] py-2',
      'data-[selected=true]:rounded-[24px] data-[selected=true]:bg-secondary-container data-[selected=true]:text-on-secondary-container',
      'motion-safe:transition-pill',
      className,
    )}
    {...props}
  />
);

/** The item's shape is its context's (--shape), in the tone it asks for (--item-tone). It turns while the item is selected. */
const CommandItemShape = ({ className, ...props }: ItemShapeProps) => (
  <Shape
    data-slot="command-item-shape"
    className={cn(
      '[--size:14px] [--tone:var(--item-tone,var(--outline))]',
      'in-data-[selected=true]:scale-130 in-data-[selected=true]:rotate-90',
      className,
    )}
    {...props}
  />
);

const CommandItemLabel = ({ className, ...props }: ComponentProps<'span'>) => (
  <span data-slot="command-item-label" className={cn('min-w-0 flex-1 truncate text-note', className)} {...props} />
);

/** What else there is to know about the item: its keys, or where it leads. */
const CommandShortcut = ({ className, ...props }: ComponentProps<'span'>) => (
  <span data-slot="command-shortcut" className={cn('text-key whitespace-nowrap text-on-surface-variant', className)} {...props} />
);

/** Under the list: which keys do what, each as a Kbd. */
const CommandFooter = ({ className, ...props }: ComponentProps<'p'>) => (
  <p
    data-slot="command-footer"
    className={cn(
      'flex items-center gap-1.5 px-6 pt-3 pb-3.5 text-[12.5px] text-on-surface-variant',
      '**:data-[slot=kbd]:bg-surface',
      // The keys after the first stand a little closer to the word before them.
      '[&>kbd+kbd]:-ml-0.5',
      className,
    )}
    {...props}
  />
);

export const Command = Object.assign(CommandRoot, {
  Input: CommandInput,
  List: CommandList,
  Empty: CommandEmpty,
  Group: CommandGroup,
  Item: CommandItem,
  ItemShape: CommandItemShape,
  ItemLabel: CommandItemLabel,
  Shortcut: CommandShortcut,
  Footer: CommandFooter,
});
