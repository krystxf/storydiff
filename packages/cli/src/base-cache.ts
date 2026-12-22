// The cache of base screenshots: a folder for each base commit and set of options, <commit>-<themes>-….

import fs from 'node:fs';
import path from 'node:path';

import { readJson, type ManifestEntry } from './lib.ts';

/** The last chunk of every PNG: a file that was cut short does not end with it. */
const PNG_END = Buffer.from('0000000049454e44ae426082', 'hex');

function isWholePng(file: string): boolean {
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

/** The folders in the cache, with the size of their files and when they were last used. */
function entriesOf(cache: string): { dir: string; bytes: number; used: number }[] {
  if (!fs.existsSync(cache)) return [];
  return fs
    .readdirSync(cache, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .flatMap(({ name }) => {
      const dir = path.join(cache, name);
      try {
        const stats = fs.readdirSync(dir, { recursive: true, encoding: 'utf8' }).map((file) => fs.lstatSync(path.join(dir, file)));
        const bytes = stats.reduce((sum, stat) => sum + (stat.isFile() ? stat.size : 0), 0);
        return [{ dir, bytes, used: fs.statSync(dir).mtimeMs }];
      } catch {
        return []; // another run removed it
      }
    });
}

/** Remove a folder of the cache, in one step for a run that reads it. */
function removeEntry(dir: string): void {
  const removed = `${dir}.removed-${process.pid}`;
  try {
    fs.renameSync(dir, removed);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return; // another run did
    throw e;
  }
  fs.rmSync(removed, { recursive: true, force: true });
}

/**
 * Note that `used` is in use now, and remove what was not used for the longest time until the rest
 * fits in `maxBytes`: how many bytes that freed. `used` stays, also when it alone is larger.
 */
export function trimCache(cache: string, { used, maxBytes }: { used: string; maxBytes: number }): number {
  const now = new Date();
  if (fs.existsSync(used)) fs.utimesSync(used, now, now);
  let [total, freed] = [0, 0];
  for (const { dir, bytes } of entriesOf(cache).toSorted((a, b) => b.used - a.used)) {
    total += bytes;
    if (total <= maxBytes || dir === used) continue;
    removeEntry(dir);
    freed += bytes;
  }
  return freed;
}

/** Remove everything in the cache: how many bytes that freed. */
export function clearCache(cache: string): number {
  const entries = entriesOf(cache);
  for (const { dir } of entries) removeEntry(dir);
  return entries.reduce((sum, { bytes }) => sum + bytes, 0);
}
