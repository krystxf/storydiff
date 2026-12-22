import type { ComponentProps } from 'react';
import { cn } from './cn.ts';

type Props = Omit<ComponentProps<'h1'>, 'children'>;

/** The name as a page's heading, lowercase in its own serif (../wordmark.css). The page gives the size. */
export const Wordmark = ({ className, ...props }: Props) => (
  <h1 className={cn('font-brand font-bold', className)} {...props}>
    storydiff
  </h1>
);
