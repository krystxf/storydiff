// shadcn/ui's Command (cmdk), as a compound component and restyled as the report's command menu: a
// large search field, grouped commands with a shape each, and a line of key hints. The filtering is
// the caller's (shouldFilter is off): cmdk keeps the keyboard, the selection and the scrolling.

import { Command as CommandPrimitive } from 'cmdk';
import type { ComponentProps } from 'react';

import { cn } from '../../lib/utils.ts';

type RootProps = ComponentProps<typeof CommandPrimitive>;
type InputProps = ComponentProps<typeof CommandPrimitive.Input>;
type ListProps = ComponentProps<typeof CommandPrimitive.List>;
type EmptyProps = ComponentProps<typeof CommandPrimitive.Empty>;
type ItemProps = ComponentProps<typeof CommandPrimitive.Item>;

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

const CommandItem = ({ className, ...props }: ItemProps) => (
  <CommandPrimitive.Item
    data-slot="command-item"
    className={cn(
      'palette-item flex min-h-12 cursor-pointer items-center gap-3.5 rounded-md px-[18px] py-2',
      'data-[selected=true]:rounded-[24px] data-[selected=true]:bg-secondary-container data-[selected=true]:text-on-secondary-container',
      'motion-safe:transition-pill',
      className,
    )}
    {...props}
  />
);

export const Command = Object.assign(CommandRoot, {
  Input: CommandInput,
  List: CommandList,
  Empty: CommandEmpty,
  Group: CommandPrimitive.Group,
  Item: CommandItem,
});
