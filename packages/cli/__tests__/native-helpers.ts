// Fixtures for the tests.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import * as Effect from 'effect/Effect';
import { PNG } from 'pngjs';

import { nodeServices, type NodeServices } from '../src/runtime.ts';

export function tempDir(prefix = 'storydiff-native-'): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

/** Run an effect on the real disk, with real commands. */
export const run = <A, E>(effect: Effect.Effect<A, E, NodeServices>): Promise<A> => Effect.runPromise(Effect.provide(effect, nodeServices));

/** A w×h PNG filled with `color`. */
export function png(w: number, h: number, color: [number, number, number, number]): Buffer {
  const img = new PNG({ width: w, height: h });
  for (let i = 0; i < img.data.length; i += 4) img.data.set(color, i);
  return PNG.sync.write(img);
}
