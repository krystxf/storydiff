import type { ComponentProps } from 'react';

import { cn } from '../cn.ts';
import { SEGMENT } from '../segment.ts';

type Link = {
  href: string;
  label: string;
  /** The page you are on. */
  isCurrent?: boolean;
};

type Props = Omit<ComponentProps<'nav'>, 'children'> & {
  'aria-label': string;
  links: readonly Link[];
};

/** Links to a few pages, with the look of a segmented ToggleGroup (../segment.ts) but not its
 *  behavior: they are links, not radios, and need no JavaScript. On a phone they are smaller, and wrap. */
export const SegmentedNav = ({ links, ...props }: Props) => (
  <nav data-slot="segmented-nav" {...props}>
    <ul className="flex flex-wrap gap-0.75">
      {links.map(({ href, label, isCurrent = false }) => (
        <li key={href} className="group/item flex">
          <a
            className={cn(
              SEGMENT,
              'inline-flex items-center text-note max-sm:h-10 max-sm:px-3.25 max-sm:text-small',
              'group-first/item:rounded-s-[22px] group-last/item:rounded-e-[22px]',
            )}
            href={href}
            aria-current={isCurrent ? 'page' : undefined}
          >
            {label}
          </a>
        </li>
      ))}
    </ul>
  </nav>
);
