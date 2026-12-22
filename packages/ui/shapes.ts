// Material's shapes as CSS polygons with the same number of points, so that one can morph into
// another. No dependencies: the website imports it, and the report inlines it as a plain script
// (packages/cli/src/ui.ts removes the types and the `export` keywords). So keep it to declarations
// and `export const`/`export function`, every top-level name exported, and types that can be
// erased (no enums or namespaces: tsconfig.json sets erasableSyntaxOnly).

/** A shape as its radius (0 to 1) for every angle around the center, in radians. */
export type Radius = (angle: number) => number;

/** Every polygon has this many points: CSS only morphs between lists of the same length. */
export const POINTS = 90;

/** A polygon() for a shape given as a radius (0 to 1) for every angle around the center. */
export function polygon(radius: Radius): string {
  const pts: string[] = [];
  for (let n = 0; n < POINTS; n++) {
    const a = (n / POINTS) * Math.PI * 2 - Math.PI / 2;
    const r = radius(a);
    pts.push(`${(50 + 50 * r * Math.cos(a)).toFixed(2)}% ${(50 + 50 * r * Math.sin(a)).toFixed(2)}%`);
  }
  return `polygon(${pts.join(',')})`;
}

/** A circle with `lobes` bumps of the given depth. */
export const scallop = (lobes: number, depth: number): Radius => (a) => 1 - depth + depth * Math.cos(lobes * (a + Math.PI / 2));

/** A rounded square (p = 4) or anything between a diamond and a square. */
export const superellipse = (p: number): Radius => (a) => {
  const r = 1 / (Math.abs(Math.cos(a)) ** p + Math.abs(Math.sin(a)) ** p) ** (1 / p);
  return r / 2 ** (0.5 - 1 / p); // so that the corners touch the edge of the box
};

/** The named shapes, as clip-path values. */
export const shapes = {
  circle: polygon(() => 1),
  burst: polygon(scallop(8, 0.1)), // a soft 8-pointed burst: something changed
  clover: polygon(scallop(4, 0.17)), // four leaves: something new
  square: polygon(superellipse(4)), // a rounded square: something gone
  cookie: polygon(scallop(6, 0.075)),
  flower: polygon(scallop(12, 0.06)),
  // Blobs with three, five and eight sides, for the numbered steps.
  threeSided: polygon(scallop(3, 0.1)),
  fiveSided: polygon(scallop(5, 0.07)),
  eightSided: polygon(scallop(8, 0.05)),
} satisfies Record<string, string>;

/** The name of a shape: `circle`, `burst`, … */
export type ShapeName = keyof typeof shapes;
