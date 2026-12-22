import type { ComponentProps } from 'react';
import { cn } from './cn.ts';

type Props = ComponentProps<'kbd'>;

/** A key chip: a small rounded mono label (`.kbd` in ../react.css), which its context can tint. */
export const Kbd = ({ className, ...props }: Props) => <kbd data-slot="kbd" className={cn('kbd', className)} {...props} />;
