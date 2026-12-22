import type { ComponentProps } from 'react';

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

/** Links to a few pages, with the look of a ToggleGroup (.segmented, in ../../segmented.css) but not its
 *  behavior: they are links, not radios, and need no JavaScript. On a phone they are smaller, and wrap. */
export const SegmentedNav = ({ links, ...props }: Props) => (
  <nav {...props}>
    <ul className="segmented flex flex-wrap">
      {links.map(({ href, label, isCurrent = false }) => (
        <li key={href} className="flex">
          <a
            className="inline-flex items-center text-note max-sm:h-10 max-sm:px-3.25 max-sm:text-small"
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
