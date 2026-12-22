import type { ComponentProps } from 'react';
import { cn } from '@storydiff/ui/react';

type Props = ComponentProps<'span'>;

/** A shape from Material's shape library (packages/ui/shapes.ts), as decoration. `.shape` in app/styles.css draws it in
 *  the shape, size and tone its context sets (--shape, --size, --tone); `data-status` sets a result's. */
export const Shape = ({ className, ...props }: Props) => <span className={cn('shape', className)} aria-hidden="true" {...props} />;
