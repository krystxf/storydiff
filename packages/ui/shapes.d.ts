export const POINTS: number;
export function polygon(radius: (angle: number) => number): string;
export function scallop(lobes: number, depth: number): (angle: number) => number;
export function superellipse(p: number): (angle: number) => number;
export const shapes: {
  circle: string;
  burst: string;
  clover: string;
  square: string;
  cookie: string;
  flower: string;
  threeSided: string;
  fiveSided: string;
  eightSided: string;
};
