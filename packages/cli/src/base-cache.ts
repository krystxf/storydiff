/* oxlint-disable typescript/no-unsafe-type-assertion */
// The cache of base screenshots: a folder for each base commit and set of options, <commit>-<themes>-….

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import * as Effect from 'effect/Effect';
import { FileSystem } from 'effect/FileSystem';
import * as Option from 'effect/Option';

import { lockOut } from './folder-lock.ts';
import { readJson, type ManifestEntry } from './lib.ts';
import { step } from './messages.ts';
import type { RunFolders } from './run-folders.ts';
import { attempt, wordsOf, type Failure } from './runtime.ts';
import type { Settings } from './settings.ts';
import { MARKER, copyFolder, makeWorkFolder, refuseLink, replaceFolder, resetFolder } from './work-folder.ts';

/** The last chunk of every PNG: a file that was cut short does not end with it. */
const PNG_END = Buffer.from('0000000049454e44ae426082', 'hex');

export const isWholePng = (bytes: Buffer): boolean => bytes.subarray(-PNG_END.length).equals(PNG_END);

const isWhole = (file: string) =>
  Effect.orElseSucceed(
    attempt(() => isWholePng(fs.readFileSync(file))),
    () => false,
  );

/** What is wrong with the screenshots in `dir` (a full disk or a cleaner took some), or null when they are all there. */
export const cacheDamage = Effect.fnUntraced(function* (dir: string) {
  const manifest = yield* Effect.option(readJson<ManifestEntry[]>(path.join(dir, 'manifest.json')));
  if (Option.isNone(manifest)) return 'manifest.json cannot be read';
  if (!Array.isArray(manifest.value)) return 'manifest.json is not a list';
  for (const { file, snapshot } of manifest.value) {
    if (file && !(yield* isWhole(path.join(dir, file)))) return `${file} is missing or cut short`;
    if (snapshot && !fs.existsSync(path.join(dir, snapshot))) return `${snapshot} is missing`;
  }
  return null;
});

/**
 * Fails when the cache is not in the main checkout itself: a commit can have a link at `.storydiff`
 * or `.storydiff/cache` that leads to any folder of the user's.
 */
export const checkCache = Effect.fnUntraced(function* (cache: string) {
  const work = path.dirname(cache);
  yield* refuseLink(work);
  yield* refuseLink(cache);
  yield* attempt(() => {
    if (!fs.existsSync(cache)) return;
    const main = fs.realpathSync(path.dirname(work));
    if (!fs.realpathSync(cache).startsWith(path.join(main, path.sep))) throw new Error(`${cache} leads out of ${main}.`);
  });
});

/** Whether `dir` is a folder that storydiff made: by its marker, never by its name, and no link to one. */
const isEntry = (dir: string) =>
  attempt(() =>
    Boolean(fs.lstatSync(dir, { throwIfNoEntry: false })?.isDirectory() && fs.lstatSync(path.join(dir, MARKER), { throwIfNoEntry: false })),
  );

/** The bytes of the files in `dir`. (With `recursive`, readdir also goes into the folders that links lead to.) */
function sizeOf(dir: string): number {
  let bytes = 0;
  for (const found of fs.readdirSync(dir, { withFileTypes: true })) {
    const at = path.join(dir, found.name);
    if (found.isDirectory()) bytes += sizeOf(at);
    else if (found.isFile()) bytes += fs.lstatSync(at).size;
  }
  return bytes;
}

type Entry = { dir: string; bytes: number; used: number };

/** Another run removed what this one looked at. */
const isGone = (e: Failure): boolean => (e.cause as NodeJS.ErrnoException | undefined)?.code === 'ENOENT';

/** The folders in the cache with the size of their files and when they were last used, and the names of the links and folders that are not storydiff's. */
const entriesOf = Effect.fnUntraced(function* (cache: string) {
  yield* checkCache(cache);
  const [entries, left]: [Entry[], string[]] = [[], []];
  for (const found of yield* attempt(() => (fs.existsSync(cache) ? fs.readdirSync(cache, { withFileTypes: true }) : []))) {
    const dir = path.join(cache, found.name);
    if (found.isFile()) continue;
    if (!(yield* isEntry(dir))) {
      left.push(found.name);
      continue;
    }
    yield* attempt(() => entries.push({ dir, bytes: sizeOf(dir), used: fs.statSync(dir).mtimeMs })).pipe(
      Effect.catchIf(isGone, () => Effect.void),
    );
  }
  return { entries, left };
});

/** Remove a folder of the cache, in one step for a run that reads it. */
const removeEntry = Effect.fnUntraced(
  function* (dir: string) {
    const removed = `${dir}.removed-${crypto.randomBytes(4).toString('hex')}`;
    yield* attempt(() => fs.renameSync(dir, removed));
    // Looked at again under a name that no other process knows: a link can have taken the place of the
    // entry since the first look, and what follows would empty the folder that it leads to.
    yield* refuseLink(removed);
    yield* attempt(() => {
      // The marker last: when this is stopped halfway, what is left is still storydiff's to remove.
      for (const name of fs.readdirSync(removed))
        if (name !== MARKER) fs.rmSync(path.join(removed, name), { recursive: true, force: true });
      fs.rmSync(removed, { recursive: true, force: true });
    });
  },
  Effect.catchIf(isGone, () => Effect.void),
);

/**
 * Note that `used` is in use now, and remove what was not used for the longest time until the rest
 * fits in `maxBytes`. `used` stays, also when it alone is larger. Returns how many bytes were freed,
 * and the names of what is not storydiff's, which stays.
 */
export const trimCache = Effect.fnUntraced(function* (cache: string, { used, maxBytes }: { used: string; maxBytes: number }) {
  yield* checkCache(cache);
  if (yield* isEntry(used)) yield* attempt(() => fs.utimesSync(used, new Date(), new Date()));
  const { entries, left } = yield* entriesOf(cache);
  let [kept, freed] = [0, 0];
  for (const { dir, bytes } of entries.toSorted((a, b) => b.used - a.used)) {
    if (dir === used || kept + bytes <= maxBytes) {
      kept += bytes;
      continue;
    }
    yield* removeEntry(dir);
    freed += bytes;
  }
  return { freed, left };
});

/** Remove all that storydiff has in the cache; returns the same as trimCache(). */
export const clearCache = Effect.fnUntraced(function* (cache: string) {
  const { entries, left } = yield* entriesOf(cache);
  for (const { dir } of entries) yield* removeEntry(dir);
  return { freed: entries.reduce((sum, { bytes }) => sum + bytes, 0), left };
});

export const megabytes = (bytes: number): string => `${(bytes / 1e6).toFixed(1)} MB`;

/** Say what is in the cache and not storydiff's: it does not count, and is never removed. */
export function sayLeft(cacheFolder: string, left: string[]): void {
  if (left.length) console.log(`Left in ${cacheFolder}, as this version of storydiff did not make them: ${left.toSorted().join(', ')}`);
}

/**
 * Take the base screenshots that the cache has; false when it has none that can be used. A copy:
 * another run can replace or remove them at any time.
 */
const takeCached = Effect.fnUntraced(function* (
  { args, platform }: Settings,
  { cacheFolder, baseDir }: RunFolders,
  entry: string,
  shortBase: string,
) {
  const disk = yield* FileSystem;
  const needsBuild = platform === 'web' && Boolean(args.review); // the base build, which --review serves too
  const isCopied = yield* Effect.gen(function* () {
    yield* checkCache(cacheFolder); // again: the builds ran since
    if (!(yield* isEntry(entry)) || (needsBuild && !fs.existsSync(path.join(entry, 'storybook')))) return false;
    const cachedBuild = path.join(yield* disk.realPath(entry), 'storybook');
    yield* resetFolder(baseDir);
    yield* copyFolder(entry, baseDir, (file) => needsBuild || file !== cachedBuild);
    return true;
  }).pipe(Effect.orElseSucceed(() => false)); // replaced or removed while it was copied
  if (!isCopied) return false;
  const damage = yield* cacheDamage(baseDir);
  if (damage) console.warn(`\n! The cached screenshots of ${shortBase} are damaged (${damage}): taking them again.`);
  return !damage;
});

/** Keep the base screenshots for the next runs: complete, or not at all. */
const keepCached = Effect.fnUntraced(function* ({ cacheFolder, baseDir, runDir }: RunFolders, entry: string) {
  const kept = path.join(runDir, 'cache');
  yield* copyFolder(baseDir, kept);
  yield* checkCache(cacheFolder);
  yield* refuseLink(entry);
  yield* makeWorkFolder(path.dirname(cacheFolder));
  yield* replaceFolder(kept, entry);
});

/**
 * Fill `baseDir` from the cache, or else with `take`, which says whether its screenshots can be kept.
 * Of the runs that need the same ones, in any worktree, one takes them and the others wait for it.
 */
export const provideBase = Effect.fnUntraced(function* <E, R>(
  settings: Settings,
  folders: RunFolders,
  { name, shortBase }: { name: string; shortBase: string },
  take: Effect.Effect<boolean, E, R>,
) {
  const { args, cacheLimit } = settings;
  const { cacheFolder } = folders;
  const entry = path.join(cacheFolder, name);
  const fill = Effect.fnUntraced(function* () {
    if (!args['no-cache'])
      yield* Effect.catch(lockOut(entry, `is taking the screenshots of ${shortBase}`), (e) =>
        Effect.sync(() => console.warn(`\n! ${e.message}\nGoing on without waiting.`)),
      );
    if (!args['no-cache'] && (yield* takeCached(settings, folders, entry, shortBase)))
      step(`Reusing the cached screenshots of ${shortBase} (--no-cache takes them again)`);
    else if (yield* take)
      yield* Effect.catch(keepCached(folders, entry), (e) =>
        Effect.sync(() => console.warn(`\n! The screenshots of ${shortBase} are not kept for the next run: ${wordsOf(e)}`)),
      );
  }, Effect.scoped);
  yield* fill();
  yield* trimCache(cacheFolder, { used: entry, maxBytes: cacheLimit }).pipe(
    Effect.match({
      onSuccess: ({ freed, left }) => {
        if (freed)
          console.log(`Removed the least recently used base screenshots from the cache: ${megabytes(freed)} freed (--cache-limit)`);
        sayLeft(cacheFolder, left);
      },
      onFailure: (e) => console.warn(`\n! The cache cannot be kept to its size: ${e.message}`),
    }),
  );
});
