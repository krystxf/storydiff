import type { CSSProperties } from 'react';
import { cn } from '@storydiff/ui/react';
import type { DiffStatus } from '../lib/model.ts';

type Props = {
  /** The result whose shape and tone it takes; without one, the shape its context sets. */
  status?: DiffStatus;
  className?: string;
  style?: CSSProperties;
};

/** A shape from Material's shape library (packages/ui/shapes.ts); `.shape` in app/styles.css draws it. */
export const Shape = ({ status, className, style }: Props) => (
  <span className={cn('shape', className)} data-status={status} aria-hidden="true" style={style} />
);
