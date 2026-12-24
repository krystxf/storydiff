import { cn } from 'cn';
import type { ComponentProps } from 'react';

import type { ShapeName } from '../shapes.ts';

declare module 'react' {
  /** The custom properties that a style sets, such as the --shape that Shape reads. */
  interface CSSProperties {
    [name: `--${string}`]: string;
  }
}

/** The clip-* utility of each shape (../tailwind.css names them). */
const CLIP_CLASSES = {
  circle: 'clip-circle',
  burst: 'clip-burst',
  clover: 'clip-clover',
  square: 'clip-square',
  cookie: 'clip-cookie',
  flower: 'clip-flower',
  threeSided: 'clip-three-sided',
  fiveSided: 'clip-five-sided',
  eightSided: 'clip-eight-sided',
} as const satisfies Record<ShapeName, string>;

/** Without a name, the shape, size and tone are its context's: the report's results set them. NOTE: `shape` has no style:
 *  the report's stylesheet restyles the shapes by this name. It goes when that is converted to utilities. */
const FROM_CONTEXT = cn(
  'shape inline-block size-(--size,12px) flex-none bg-(--tone,var(--primary)) [clip-path:var(--shape,circle(50%))]',
  'motion-safe:transition-shape-tone',
);

type Props = ComponentProps<'span'> & {
  /** The shape to clip to; the caller sizes and colors it with classes. Without one, it takes the shape, size and tone its
   *  context sets (--shape, --size, --tone). */
  shape?: ShapeName;
  /** With `shape`: spring into a new shape, turn or size when a class changes it, unless the reader asked for less motion. */
  isMorphing?: boolean;
};

/** A shape from Material's shape library (../shapes.ts), empty or around something. Empty, it is decoration. */
export const Shape = ({ shape, isMorphing = false, className, ...props }: Props) => (
  <span
    data-slot="shape"
    className={cn(shape ? CLIP_CLASSES[shape] : FROM_CONTEXT, isMorphing && 'motion-safe:transition-shape', className)}
    {...props}
    aria-hidden={props['aria-hidden'] ?? (props.children ? undefined : 'true')}
  />
);
