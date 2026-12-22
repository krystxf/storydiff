// Material's shapes as CSS polygons with the same number of points, so one can morph into
// another. They are defined in packages/ui, which the report page inlines as well.

import { shapes } from '@storydiff/ui/shapes.ts';

export { shapes };

/** The shapes as CSS custom properties, for a style attribute on <html>: the clip-* utilities read them. */
export const shapeVariables = Object.entries(shapes)
  .map(([name, value]) => `--shape-${name}:${value}`)
  .join(';');

/** The clip-* utility of each shape the site draws (packages/ui/tailwind.css names them). */
export const clipClasses = {
  burst: 'clip-burst',
  clover: 'clip-clover',
  cookie: 'clip-cookie',
  flower: 'clip-flower',
  threeSided: 'clip-three-sided',
  fiveSided: 'clip-five-sided',
  eightSided: 'clip-eight-sided',
} as const satisfies Partial<Record<keyof typeof shapes, string>>;

export type ShapeName = keyof typeof clipClasses;
