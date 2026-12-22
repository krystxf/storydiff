// Runs of storydiff write to the same folders (the static dir of a project, the shared cache), one at a time.

import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { takeLock, type Holder } from './lock.ts';

/** How long a run waits for the work of others: longer than some slow builds together. */
export const MAX_WAIT_MINUTES = 30;
/**
 * A run is said to have the lock once every look at it for this long, two at least, found the same
 * lock file: one that only tries too writes its file anew each time.
 */
const SAY_AFTER_MS = 500;

type Waiting = {
  /** What the run that has the lock does, for whoever waits: "is building into …". */
  doing: string;
  /** Told once who has the lock, when there is somebody to wait for. */
  onWait: (holder: Holder) => void;
  minutes?: number;
};

/** Wait until no other run writes to `folder`, then keep them out: returns what lets them in again. Throws after `minutes`. */
export async function lockFolder(folder: string, { doing, onWait, minutes = MAX_WAIT_MINUTES }: Waiting): Promise<() => void> {
  let parent = path.dirname(folder); // the folder itself may not be there yet, or be a link that a build replaces
  if (fs.existsSync(parent)) parent = fs.realpathSync(parent);
  const id = crypto
    .createHash('sha256')
    .update(path.join(parent, path.basename(folder)))
    .digest('hex')
    .slice(0, 12);
  const name = path.join(os.tmpdir(), `storydiff-folder-${id}`);
  const start = Date.now();
  let isSaid = false;
  let seen: { holder: Holder; since: number } | undefined;
  for (;;) {
    const lock = takeLock(name);
    if (typeof lock === 'function') return lock;
    if (Date.now() - start > minutes * 60_000) {
      throw new Error(
        `Waited ${minutes} minutes for another storydiff run (pid ${lock.pid}) that ${doing}. ` +
          `If there is no such run, remove ${lock.file}.`,
      );
    }
    if (seen?.holder.pid !== lock.pid || seen.holder.started !== lock.started) {
      seen = { holder: lock, since: Date.now() };
    } else if (!isSaid && Date.now() - seen.since > SAY_AFTER_MS) {
      isSaid = true;
      onWait(lock);
    }
    await new Promise((resolve) => setTimeout(resolve, 50 + Math.random() * 100));
  }
}
