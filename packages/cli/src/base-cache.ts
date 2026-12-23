/* oxlint-disable typescript/no-unsafe-type-assertion */
// The cache of base screenshots: a folder for each base commit and set of options, <commit>-<themes>-….

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import { readJson, type ManifestEntry } from './lib.ts';
import { MARKER, refuseLink } from './work-folder.ts';

/** The last chunk of every PNG: a file that was cut short does not end with it. */
const PNG_END = Buffer.from('0000000049454e44ae426082', 'hex');

export function isWholePng(file: string): boolean {
  try {
    return fs.readFileSync(file).subarray(-PNG_END.length).equals(PNG_END);
  } catch {
    return false;
  }
}

/** What is wrong with the screenshots in `dir` (a full disk or a cleaner took some), or null when they are all there. */
export function cacheDamage(dir: string): string | null {
  let manifest: ManifestEntry[];
  try {
    manifest = readJson<ManifestEntry[]>(path.join(dir, 'manifest.json'));
  } catch {
    return 'manifest.json cannot be read';
  }
  if (!Array.isArray(manifest)) return 'manifest.json is not a list';
  for (const { file, snapshot } of manifest) {
    if (file && !isWholePng(path.join(dir, file))) return `${file} is missing or cut short`;
    if (snapshot && !fs.existsSync(path.join(dir, snapshot))) return `${snapshot} is missing`;
  }
  return null;
}

/**
 * Throws when the cache is not in the main checkout itself: a commit can have a link at `.storydiff`
 * or `.storydiff/cache` that leads to any folder of the user's.
 */
export function checkCache(cache: string): void {
  const work = path.dirname(cache);
  refuseLink(work);
  refuseLink(cache);
  if (!fs.existsSync(cache)) return;
  const main = fs.realpathSync(path.dirname(work));
  if (!fs.realpathSync(cache).startsWith(path.join(main, path.sep))) throw new Error(`${cache} leads out of ${main}.`);
}

/** Whether `dir` is a folder that storydiff made: by its marker, never by its name, and no link to one. */
export const isEntry = (dir: string): boolean =>
  Boolean(fs.lstatSync(dir, { throwIfNoEntry: false })?.isDirectory() && fs.lstatSync(path.join(dir, MARKER), { throwIfNoEntry: false }));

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

/** The folders in the cache with the size of their files and when they were last used, and the names of the links and folders that are not storydiff's. */
function entriesOf(cache: string): { entries: Entry[]; left: string[] } {
  checkCache(cache);
  const [entries, left]: [Entry[], string[]] = [[], []];
  for (const found of fs.existsSync(cache) ? fs.readdirSync(cache, { withFileTypes: true }) : []) {
    const dir = path.join(cache, found.name);
    if (found.isFile()) continue;
    if (!isEntry(dir)) {
      left.push(found.name);
      continue;
    }
    try {
      entries.push({ dir, bytes: sizeOf(dir), used: fs.statSync(dir).mtimeMs });
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e; // another run removed it
    }
  }
  return { entries, left };
}

/** Remove a folder of the cache, in one step for a run that reads it. */
function removeEntry(dir: string): void {
  const removed = `${dir}.removed-${crypto.randomBytes(4).toString('hex')}`;
  try {
    fs.renameSync(dir, removed);
    // Looked at again under a name that no other process knows: a link can have taken the place of the
    // entry since the first look, and what follows would empty the folder that it leads to.
    refuseLink(removed);
    // The marker last: when this is stopped halfway, what is left is still storydiff's to remove.
    for (const name of fs.readdirSync(removed)) if (name !== MARKER) fs.rmSync(path.join(removed, name), { recursive: true, force: true });
    fs.rmSync(removed, { recursive: true, force: true });
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e; // another run removed it
  }
}

/** How many bytes were freed, and the names of what is not storydiff's, which stays. */
type Freed = { freed: number; left: string[] };

/**
 * Note that `used` is in use now, and remove what was not used for the longest time until the rest
 * fits in `maxBytes`. `used` stays, also when it alone is larger.
 */
export function trimCache(cache: string, { used, maxBytes }: { used: string; maxBytes: number }): Freed {
  checkCache(cache);
  const now = new Date();
  if (isEntry(used)) fs.utimesSync(used, now, now);
  const { entries, left } = entriesOf(cache);
  let [kept, freed] = [0, 0];
  for (const { dir, bytes } of entries.toSorted((a, b) => b.used - a.used)) {
    if (dir === used || kept + bytes <= maxBytes) {
      kept += bytes;
      continue;
    }
    removeEntry(dir);
    freed += bytes;
  }
  return { freed, left };
}

/** Remove all that storydiff has in the cache. */
export function clearCache(cache: string): Freed {
  const { entries, left } = entriesOf(cache);
  for (const { dir } of entries) removeEntry(dir);
  return { freed: entries.reduce((sum, { bytes }) => sum + bytes, 0), left };
}
