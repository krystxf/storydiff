// shadcn/ui's Textarea, restyled: a field for a message. It grows with its text up to a height, and then
// scrolls, where the browser can (field-sizing); elsewhere it keeps its rows and can be dragged taller.

import { cn } from 'cn';
import type { ComponentProps } from 'react';

export const Textarea = ({ className, ...props }: ComponentProps<'textarea'>) => (
  <textarea
    data-slot="textarea"
    className={cn(
      'm-0 box-border field-sizing-content max-h-48 min-h-20 w-full resize-y rounded-md border border-input bg-surface px-3.5 py-3',
      'text-base text-on-surface outline-none placeholder:text-on-surface-variant md:text-sm',
      'focus-visible:border-ring focus-visible:ring-1 focus-visible:ring-ring',
      'disabled:cursor-not-allowed disabled:opacity-50',
      'aria-invalid:border-destructive aria-invalid:ring-1 aria-invalid:ring-destructive aria-invalid:focus-visible:ring-2',
      className,
    )}
    {...props}
  />
);
