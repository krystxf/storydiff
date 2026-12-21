// Material's shapes as CSS polygons with the same number of points, so that one can morph into
// another. Plain ESM, no dependencies: the website imports it, and the report inlines it (its
// `export` keywords are stripped, see packages/cli/src/ui.mts), so keep it to declarations and
// `export const`/`export function`.

/** Every polygon has this many points: CSS only morphs between lists of the same length. */
export const POINTS = 90;

/**
 * A polygon() for a shape given as a radius (0 to 1) for every angle around the center.
 * @param {(angle: number) => number} radius
 * @returns {string}
 */
export function polygon(radius) {
  const pts = [];
  for (let n = 0; n < POINTS; n++) {
    const a = (n / POINTS) * Math.PI * 2 - Math.PI / 2;
    const r = radius(a);
    pts.push(`${(50 + 50 * r * Math.cos(a)).toFixed(2)}% ${(50 + 50 * r * Math.sin(a)).toFixed(2)}%`);
  }
  return `polygon(${pts.join(',')})`;
}

/**
 * A circle with `lobes` bumps of the given depth.
 * @param {number} lobes
 * @param {number} depth
 * @returns {(angle: number) => number}
 */
export const scallop = (lobes, depth) => (a) => 1 - depth + depth * Math.cos(lobes * (a + Math.PI / 2));

/**
 * A rounded square (p = 4) or anything between a diamond and a square.
 * @param {number} p
 * @returns {(angle: number) => number}
 */
export const superellipse = (p) => (a) => {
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
};
