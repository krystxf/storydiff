/* oxlint-disable typescript/no-unsafe-type-assertion */
// What the platforms' capture.ts scripts share: theme arguments, finding out whether a commit has
// stories, clearing an earlier run's outputs, console progress, and checking the manifest.json a
// native test wrote. Dependency-free.

import fs from 'node:fs';
import path from 'node:path';

import type { ManifestEntry } from './lib.ts';
import { PLATFORM_LABEL, type Platform } from './platforms.ts';

export const THEMES: ReadonlySet<string> = new Set(['light', 'dark']);

/** "light, dark" -> ['light', 'dark'] (default both); throws for anything but light and dark. */
export function parseThemes(arg: string | undefined): [string, ...string[]] {
  const themes = (arg || 'light,dark')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  const [first, ...rest] = themes;
  if (!first || themes.some((t) => !THEMES.has(t))) {
    throw new Error(`Unsupported themes "${themes.join(',')}": use light, dark or both.`);
  }
  return [first, ...rest];
}

/** A trimmed string option from scriptArgs(), or '' when missing. */
export const stringArg = (args: Record<string, string | undefined>, key: string): string => args[key]?.trim() ?? '';

/** Delete `names` and every *.png in `dir`, so nothing stale from an earlier run is validated or uploaded. */
export function clearOutputs(dir: string, names: string[]): void {
  for (const name of fs.readdirSync(dir)) {
    if (names.includes(name) || name.endsWith('.png')) {
      fs.rmSync(path.join(dir, name), { recursive: true, force: true });
    }
  }
}

/**
 * The first file under `dir` (depth-first, a folder's own files before its subfolders) whose name
 * ends with `ext` and whose content matches `re`. Hidden folders and `skipDirs` are not searched;
 * a missing `dir` (e.g. the app folder doesn't exist in this commit) finds nothing.
 */
export function findStoryImport(dir: string, ext: string, re: RegExp, skipDirs: ReadonlySet<string>): string | null {
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return null;
  }
  for (const e of entries) {
    const file = path.join(dir, e.name);
    if (e.isFile() && e.name.endsWith(ext) && re.test(fs.readFileSync(file, 'utf8'))) return file;
  }
  for (const e of entries) {
    if (!e.isDirectory() || e.name.startsWith('.') || skipDirs.has(e.name)) continue;
    const found = findStoryImport(path.join(dir, e.name), ext, re, skipDirs);
    if (found) return found;
  }
  return null;
}

/** Quote an argument for a copy-pasteable shell command line. */
export const shellQuote = (a: string): string => (/^[\w@%+=:,./-]+$/.test(a) ? a : `'${a.replaceAll("'", `'\\''`)}'`);

/** Console progress: `say` prefixes the time since start; `quietFor` is how long nothing was said. */
export function progress(): { say: (msg: string) => void; quietFor: () => number } {
  const startedAt = Date.now();
  let lastSaid = Date.now();
  const elapsed = (): string => {
    const s = Math.round((Date.now() - startedAt) / 1000);
    return `${Math.floor(s / 60)}m${String(s % 60).padStart(2, '0')}s`;
  };
  return {
    say(msg) {
      console.log(`  [${elapsed()}] ${msg}`);
      lastSaid = Date.now();
    },
    quietFor: () => Date.now() - lastSaid,
  };
}

export type ManifestCheck = {
  outDir: string;
  platform: Platform;
  themes: string[];
  /** Appended to "The test wrote no manifest.json" when there is none. */
  missingHint: string;
  /** Printed when the manifest is empty and nothing else went wrong. */
  noStoriesWarning: string;
};

/**
 * Check the manifest.json a native test wrote to `outDir`: every entry names a story, the
 * platform and a theme, no story appears twice, and every file exists. Prints the summary and
 * the stories that failed to render. Adds what is wrong to `problems` (the capture's earlier
 * problems, e.g. a failed test run) and returns it: empty when the capture is good.
 */
export function checkManifest(c: ManifestCheck, problems: string[] = []): string[] {
  const manifestPath = path.join(c.outDir, 'manifest.json');
  let manifest: ManifestEntry[] = [];
  let isManifestRead = false;
  if (!fs.existsSync(manifestPath)) {
    problems.push(`The test wrote no manifest.json${c.missingHint}`);
  } else {
    try {
      manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as ManifestEntry[];
      if (!Array.isArray(manifest)) throw new TypeError('not a JSON array');
      isManifestRead = true;
    } catch (e) {
      problems.push(`manifest.json is not a valid manifest: ${(e as Error).message}`);
      manifest = [];
    }
  }

  const seen = new Map<string, ManifestEntry>();
  const failed: ManifestEntry[] = [];
  for (const [i, m] of manifest.entries()) {
    const where = `manifest.json[${i}]`;
    const strings = (['id', 'title', 'name', 'theme'] as const).filter((k) => typeof m?.[k] !== 'string' || !m[k]);
    if (strings.length) {
      problems.push(`${where} has no ${strings.join(', ')}: ${JSON.stringify(m)}`);
      continue;
    }
    if (m.platform !== c.platform)
      problems.push(`${where} (${m.id}) has platform ${JSON.stringify(m.platform)}, expected "${c.platform}".`);
    const key = `${m.id}__${m.theme}`;
    const same = seen.get(key);
    if (same) {
      problems.push(
        `${where}: "${same.title} › ${same.name}" and "${m.title} › ${m.name}" have the same story id, ${m.id} (${m.theme}). ` +
          'An id keeps only the letters a-z and the digits of the title and the name: rename one of them so that these differ.',
      );
    }
    seen.set(key, m);
    if (m.file === null || m.file === undefined) {
      failed.push(m);
    } else if (typeof m.file !== 'string' || path.basename(m.file) !== m.file || !fs.existsSync(path.join(c.outDir, m.file))) {
      problems.push(`${where} (${m.id}, ${m.theme}) points at a missing file: ${JSON.stringify(m.file)}`);
    }
  }

  if (isManifestRead) {
    const captured = manifest.length - failed.length;
    console.log(
      `Captured ${captured}/${manifest.length} ${PLATFORM_LABEL[c.platform]} screenshots (themes: ${c.themes.join(', ')}), ${failed.length} failed -> ${c.outDir}`,
    );
  }
  for (const m of failed) console.error(`  ✗ ${m.title} › ${m.name} [${m.theme}]: ${m.error || 'no error message'}`);
  if (failed.length) problems.push(`${failed.length} stor${failed.length === 1 ? 'y' : 'ies'} failed to render.`);
  if (!manifest.length && !problems.length) console.warn(c.noStoriesWarning);
  return problems;
}
