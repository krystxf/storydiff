import type { ComponentProps } from 'react';

import { cn } from './cn.ts';

const SIZES = {
  small: 'kbd', // in ../react.css
  large: 'rounded-sm bg-surface px-2 py-0.75 text-key font-medium text-on-surface',
} as const;

type Props = ComponentProps<'kbd'> & {
  /** small: in the report's controls, which can tint it; large: in the text of a page. */
  size?: keyof typeof SIZES;
};

/** A key to press, as a chip. */
export const Kbd = ({ size = 'small', className, ...props }: Props) => (
  <kbd data-slot="kbd" className={cn(SIZES[size], className)} {...props} />
);
