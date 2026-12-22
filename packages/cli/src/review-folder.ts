// The folder of one `storydiff --review` run. A review waits for a person, and another one can start in
// the same repository meanwhile (a second terminal, a git hook): each keeps its pictures and report to itself.
import fs from 'node:fs';
import path from 'node:path';

import { isRunning } from './lib.ts';

/** How many folders of ended reviews stay: whoever reads the `--json` result still finds its pictures. */
const KEPT = 3;
/** When the review started and its process: 2026-12-22T14-01-22-4711. */
const NAME = /^\d{4}-\d\d-\d\dT\d\d-\d\d-\d\d-(\d+)$/;

/** Remove the folders of the reviews that have ended, but the newest. */
function removeOld(reviews: string): void {
  const ended = fs.readdirSync(reviews).filter((name) => {
    const pid = NAME.exec(name)?.[1];
    return pid !== undefined && !isRunning(Number(pid));
  });
  // A review that was killed could not remove its copies of the Storybook builds.
  for (const name of ended) fs.rmSync(path.join(reviews, name, 'storybook'), { recursive: true, force: true });
  for (const name of ended.sort().slice(0, -KEPT)) fs.rmSync(path.join(reviews, name), { recursive: true, force: true });
}

/** Make this run's folder in `<work>/reviews`, and make room for it. */
export function makeReviewFolder(work: string): string {
  const reviews = path.join(work, 'reviews');
  const folder = path.join(reviews, `${new Date().toISOString().slice(0, 19).replaceAll(':', '-')}-${process.pid}`);
  fs.mkdirSync(folder, { recursive: true });
  removeOld(reviews);
  return folder;
}

/**
 * Copy a Storybook build, as clones where the disk can make them, which take no time or space. Links in it (or `from`
 * itself, when it is one) must not lead back to the original, which can be built again: one to a file of the build
 * leads to the copy of that file. Any other leads where it did, and the servers refuse it as they do in the original.
 */
export function copyBuild(from: string, to: string): void {
  const root = fs.realpathSync(from);
  fs.cpSync(root, to, {
    recursive: true,
    mode: fs.constants.COPYFILE_FICLONE,
    filter: (source, copy) => {
      if (!fs.lstatSync(source).isSymbolicLink()) return true;
      if (!fs.existsSync(source)) return false; // it leads nowhere
      const target = fs.realpathSync(source);
      const inBuild = path.relative(root, target);
      const isInBuild = inBuild !== '..' && !inBuild.startsWith(`..${path.sep}`) && !path.isAbsolute(inBuild);
      fs.symlinkSync(isInBuild ? path.relative(path.dirname(copy), path.join(to, inBuild)) || '.' : target, copy);
      return false;
    },
  });
}
