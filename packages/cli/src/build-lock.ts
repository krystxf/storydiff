// Runs of storydiff in one folder build Storybook into the same static dir, one at a time.

import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { takeLock } from './lock.ts';

/** Wait until no other run builds into `staticDir`, then keep them out: returns what lets them in again. */
export async function lockBuild(staticDir: string, onWait: (pid: number) => void): Promise<() => void> {
  let folder = path.dirname(staticDir); // the static dir itself may not be there yet, or be a link that a build replaces
  if (fs.existsSync(folder)) folder = fs.realpathSync(folder);
  const id = crypto
    .createHash('sha256')
    .update(path.join(folder, path.basename(staticDir)))
    .digest('hex')
    .slice(0, 12);
  const name = path.join(os.tmpdir(), `storydiff-static-${id}`);
  for (let isWaiting = false; ; isWaiting = true) {
    const lock = takeLock(name);
    if (typeof lock === 'function') return lock;
    if (!isWaiting) onWait(lock.pid);
    await new Promise((resolve) => setTimeout(resolve, 50 + Math.random() * 100));
  }
}
