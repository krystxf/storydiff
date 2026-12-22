import type { ComponentProps } from 'react';
import { cn } from './cn.ts';

type Props = ComponentProps<'span'>;

/** A shape from Material's shape library (../shapes.ts), as decoration. `.shape` in ../react.css draws it in
 *  the shape, size and tone its context sets (--shape, --size, --tone). */
export const Shape = ({ className, ...props }: Props) => <span className={cn('shape', className)} aria-hidden="true" {...props} />;
