// Runs of storydiff write to the same folders (the static dir of a project, the shared cache), one at a time.

import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import * as Clock from 'effect/Clock';
import * as Effect from 'effect/Effect';
import * as Random from 'effect/Random';

import { takeLock, type Holder } from './lock.ts';
import { attempt, Failure } from './runtime.ts';

/** How long a run waits for the work of others: longer than some slow builds together. */
const MAX_WAIT_MINUTES = 30;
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
};

/** Wait until no other run writes to `folder`, then keep them out until the scope closes. Fails after MAX_WAIT_MINUTES. */
export const lockFolder = Effect.fnUntraced(function* (folder: string, { doing, onWait }: Waiting) {
  let parent = path.dirname(folder); // the folder itself may not be there yet, or be a link that a build replaces
  if (fs.existsSync(parent)) parent = yield* attempt(() => fs.realpathSync(parent));
  const id = crypto
    .createHash('sha256')
    .update(path.join(parent, path.basename(folder)))
    .digest('hex')
    .slice(0, 12);
  const name = path.join(os.tmpdir(), `storydiff-folder-${id}`);
  const start = yield* Clock.currentTimeMillis;
  let isSaid = false;
  let seen: { holder: Holder; since: number } | undefined;
  for (;;) {
    const holder = yield* takeLock(name).pipe(Effect.as(undefined), Effect.catchTag('LockHeld', Effect.succeed));
    if (!holder) return;
    const now = yield* Clock.currentTimeMillis;
    if (now - start > MAX_WAIT_MINUTES * 60_000) {
      return yield* new Failure({
        message:
          `Waited ${MAX_WAIT_MINUTES} minutes for another storydiff run (pid ${holder.pid}) that ${doing}. ` +
          `If there is no such run, remove ${holder.file}.`,
      });
    }
    if (seen?.holder.pid !== holder.pid || seen.holder.started !== holder.started) {
      seen = { holder, since: now };
    } else if (!isSaid && now - seen.since > SAY_AFTER_MS) {
      isSaid = true;
      onWait(holder);
    }
    yield* Effect.sleep(yield* Random.nextBetween(50, 150));
  }
});

/** Wait for other runs that write to `folder`, saying so, and keep them out until the scope closes. */
export const lockOut = (folder: string, doing: string) =>
  lockFolder(folder, {
    doing,
    onWait: ({ pid, file }) =>
      console.log(
        `Another storydiff run (pid ${pid}) ${doing}: waiting for that, ${MAX_WAIT_MINUTES} minutes at most (lock file: ${file}).`,
      ),
  });
