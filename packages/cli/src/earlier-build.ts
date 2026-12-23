import fs from 'node:fs';
import path from 'node:path';

import * as Effect from 'effect/Effect';

import { attempt } from './runtime.ts';

/**
 * Take the index.json of an earlier Storybook build out of `staticDir` while a new one is made. A
 * build that writes to another folder, or writes nothing, then leaves no index.json, and the old
 * stories are not compared by mistake. (Looking at its date instead would stop the ones that only
 * restore a cached build, as Turborepo and Nx do: with the file gone, they bring it back.)
 */
export const setAsideEarlierBuild = (staticDir: string) =>
  attempt(() => {
    const file = path.join(staticDir, 'index.json');
    const stat = fs.statSync(file, { throwIfNoEntry: false });
    if (!stat?.isFile()) return { from: null, restore: Effect.void };
    const content = fs.readFileSync(file);
    fs.rmSync(file);
    return {
      /** When it was made; null when there was no build. */
      from: stat.mtime,
      /** Put it back, unless a new build took its place or the folder was emptied. */
      restore: attempt(() => {
        if (fs.existsSync(file) || !fs.existsSync(staticDir) || !fs.readdirSync(staticDir).length) return;
        fs.writeFileSync(file, content);
        fs.utimesSync(file, stat.atime, stat.mtime);
      }),
    };
  });
