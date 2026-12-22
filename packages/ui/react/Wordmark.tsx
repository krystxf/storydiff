import type { ComponentProps } from 'react';

import { cn } from './cn.ts';
import { Shape } from './Shape.tsx';

type WordmarkProps = Omit<ComponentProps<'h1'>, 'children'>;

/** The name as a page's heading, lowercase in its own serif (../wordmark.css). The page gives the size. */
export const Wordmark = ({ className, ...props }: WordmarkProps) => (
  <h1 className={cn('font-brand font-bold', className)} {...props}>
    storydiff
  </h1>
);

type WordmarkLinkProps = Omit<ComponentProps<'a'>, 'children'> & { href: string };

/** The name as a link (home), after a blob that turns into a clover under the pointer. */
export const WordmarkLink = ({ className, ...props }: WordmarkLinkProps) => (
  <a className={cn('group inline-flex items-center gap-2.5 font-brand text-wordmark font-bold', className)} {...props}>
    <Shape shape="cookie" isMorphing className="inline-block size-6.5 flex-none bg-primary group-hover:rotate-90 group-hover:clip-clover" />
    storydiff
  </a>
);
