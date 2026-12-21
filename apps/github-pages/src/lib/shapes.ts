// Material's shapes as CSS polygons with the same number of points, so one can morph into
// another. The report page (scripts/report/report.js) draws its shapes the same way.
const POINTS = 90;

function polygon(radius: (angle: number) => number): string {
  const points: string[] = [];
  for (let n = 0; n < POINTS; n++) {
    const a = (n / POINTS) * Math.PI * 2 - Math.PI / 2;
    const r = radius(a);
    points.push(`${(50 + 50 * r * Math.cos(a)).toFixed(2)}% ${(50 + 50 * r * Math.sin(a)).toFixed(2)}%`);
  }
  return `polygon(${points.join(',')})`;
}
const scallop = (lobes: number, depth: number) => (a: number) => 1 - depth + depth * Math.cos(lobes * (a + Math.PI / 2));
const superellipse = (p: number) => (a: number) =>
  1 / (Math.abs(Math.cos(a)) ** p + Math.abs(Math.sin(a)) ** p) ** (1 / p) / 2 ** (0.5 - 1 / p);

export const shapes = {
  circle: polygon(() => 1),
  burst: polygon(scallop(8, 0.1)),
  clover: polygon(scallop(4, 0.17)),
  square: polygon(superellipse(4)),
  cookie: polygon(scallop(6, 0.075)),
  flower: polygon(scallop(12, 0.06)),
  // Blobs with two, five and eight sides, for the numbered steps.
  twoSided: polygon((a) => 0.86 - 0.14 * Math.cos(2 * (a + Math.PI / 2))), // a flattened circle
  fiveSided: polygon(scallop(5, 0.07)),
  eightSided: polygon(scallop(8, 0.05)),
};

/** The shapes as CSS custom properties, for a style attribute on <html>. */
export const shapeVariables = Object.entries(shapes)
  .map(([name, value]) => `--shape-${name}:${value}`)
  .join(';');
