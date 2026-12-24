// Fixtures for the tests: solid-color PNGs, capture folders and running the scripts.

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import * as Effect from 'effect/Effect';
import { PNG } from 'pngjs';

import type { ManifestEntry, Platform } from '../scripts/lib.ts';
import { nodeServices, type NodeServices } from '../scripts/runtime.ts';

export const SCRIPTS = fileURLToPath(new URL('../scripts/', import.meta.url));

export function tempDir(prefix = 'native-core-'): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

/** Run an effect on the real disk, with real commands. */
export const run = <A, E>(effect: Effect.Effect<A, E, NodeServices>): Promise<A> => Effect.runPromise(Effect.provide(effect, nodeServices));

export type Rgba = [number, number, number, number];

/** A w×h PNG filled with `color`, with an optional rectangle of `patch.color`. */
export function png(w: number, h: number, color: Rgba, patch?: { x: number; y: number; w: number; h: number; color: Rgba }): Buffer {
  const img = new PNG({ width: w, height: h });
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const isInPatch = patch && x >= patch.x && x < patch.x + patch.w && y >= patch.y && y < patch.y + patch.h;
      img.data.set(isInPatch ? patch.color : color, (w * y + x) * 4);
    }
  }
  return PNG.sync.write(img);
}

export type Shot = {
  id: string;
  title: string;
  name: string;
  theme: string;
  png?: Buffer;
  error?: string;
  storyFile?: string;
};

/** Write `<dir>/<id>__<theme>.png` for each shot and the manifest.json listing them. */
export function writeCapture(dir: string, platform: Platform, shots: Shot[]): void {
  fs.mkdirSync(dir, { recursive: true });
  const manifest: ManifestEntry[] = shots.map((s) => {
    const file = `${s.id}__${s.theme}.png`;
    if (s.png) fs.writeFileSync(path.join(dir, file), s.png);
    return {
      id: s.id,
      title: s.title,
      name: s.name,
      platform,
      theme: s.theme,
      file: s.png ? file : null,
      ...(s.error && { error: s.error }),
      storyFile: s.storyFile,
    };
  });
  fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify(manifest, null, 2));
}

/** Run one of the scripts with Node, in `cwd`, with only `env` (plus PATH) set. */
export function runScript(script: string, args: string[], env: Record<string, string>, cwd: string) {
  const res = spawnSync(process.execPath, ['--disable-warning=ExperimentalWarning', path.join(SCRIPTS, script), ...args], {
    cwd,
    env: { PATH: process.env.PATH ?? '', ...env },
    encoding: 'utf8',
  });
  return { code: res.status, stdout: res.stdout, stderr: res.stderr };
}

const WHITE: Rgba = [255, 255, 255, 255];
const BLUE: Rgba = [0, 0, 255, 255];
const RED: Rgba = [255, 0, 0, 255];

/**
 * A captures folder with every outcome, per platform: Button/Primary changed (a 10×10 patch =
 * 100 pixels), Button/Ghost unchanged, Card/Default changed in size, Badge/New added,
 * Badge/Old removed, Chip/Tiny below the 20-pixel minimum (4 pixels), and Broken/Story failed
 * to render in head (an error: it was not compared).
 */
export function writeScenario(captures: string, platforms: readonly Platform[]): void {
  for (const platform of platforms) {
    const base = path.join(captures, platform, 'base');
    const head = path.join(captures, platform, 'head');
    const common = (theme: string): Shot[] => [{ id: 'button--ghost', title: 'UI/Button', name: 'Ghost', theme, png: png(40, 30, WHITE) }];
    writeCapture(
      base,
      platform,
      ['light', 'dark'].flatMap((theme) => [
        ...common(theme),
        { id: 'button--primary', title: 'UI/Button', name: 'Primary', theme, png: png(40, 30, BLUE) },
        { id: 'card--default', title: 'UI/Card', name: 'Default', theme, png: png(40, 30, WHITE) },
        { id: 'badge--old', title: 'UI/Badge', name: 'Old', theme, png: png(20, 20, RED) },
        { id: 'chip--tiny', title: 'UI/Chip', name: 'Tiny', theme, png: png(20, 20, WHITE) },
        { id: 'broken--story', title: 'UI/Broken', name: 'Story', theme, png: png(20, 20, WHITE) },
      ]),
    );
    writeCapture(
      head,
      platform,
      ['light', 'dark'].flatMap((theme) => [
        ...common(theme),
        {
          id: 'button--primary',
          title: 'UI/Button',
          name: 'Primary',
          theme,
          png: png(40, 30, BLUE, { x: 5, y: 5, w: 10, h: 10, color: RED }),
        },
        { id: 'card--default', title: 'UI/Card', name: 'Default', theme, png: png(40, 36, WHITE) },
        { id: 'badge--new', title: 'UI/Badge', name: 'New', theme, png: png(20, 20, BLUE) },
        {
          id: 'chip--tiny',
          title: 'UI/Chip',
          name: 'Tiny',
          theme,
          png: png(20, 20, WHITE, { x: 0, y: 0, w: 2, h: 2, color: [0, 0, 0, 255] }),
        },
        { id: 'broken--story', title: 'UI/Broken', name: 'Story', theme, error: 'story did not render' },
      ]),
    );
  }
}
