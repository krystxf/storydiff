// The screenshots of a base commit that an earlier run kept in <out>/cache.

import fs from 'node:fs';
import path from 'node:path';

import { readJson, type ManifestEntry } from './lib.ts';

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
