// The folders storydiff writes to and empties again on the next run: <out>/head, <out>/out and those
// in <out>/cache. --out can name any folder of the user's, the project's own included, where `out/`
// is what Next.js exports to. So nothing is removed by its name alone: a folder is emptied only when
// it carries storydiff's marker, or holds nothing but files that older versions (without one) wrote.
import fs from 'node:fs';
import path from 'node:path';

const MARKER = '.storydiff-folder';
const MARKER_TEXT = 'storydiff made this folder, and empties it on its next run.\n';

/** A screenshot, a diff image or a snapshot: `<story id>__<theme>[.before].png`. */
const STORY_FILE = /__[A-Za-z0-9_-]+(\.(before|after|diff))?\.(png|snapshot\.json)$/;
const OTHER_FILES = new Set([
  'manifest.json',
  'cache.json',
  'report.json',
  'review.json',
  'storydiff-report.html',
  'storybook',
  'a11y.json',
  'metro.log',
  'failure.png',
  'stuck-screen.png',
  '.DS_Store',
]);

/** Whether a folder without a marker holds the output of an older storydiff and nothing else. */
function isOldOutput(names: string[]): boolean {
  const isKnown = (name: string): boolean => STORY_FILE.test(name) || OTHER_FILES.has(name) || name.startsWith('crash-');
  // The other names alone (a web app's manifest.json) say nothing about who wrote them.
  return names.every(isKnown) && names.some((name) => STORY_FILE.test(name) || ['storydiff-report.html', 'metro.log'].includes(name));
}

/** Throws when `dir` holds something that storydiff did not put there. */
export function checkFolder(dir: string): void {
  const stat = fs.statSync(dir, { throwIfNoEntry: false });
  if (!stat) return;
  if (!stat.isDirectory()) throw new Error(`${dir} is a file, and storydiff needs a folder there. Pass another --out folder.`);
  const names = fs.readdirSync(dir);
  if (!names.length || names.includes(MARKER) || isOldOutput(names)) return;
  const listed = names.slice(0, 3).join(', ') + (names.length > 3 ? ', …' : '');
  throw new Error(
    `${dir} has files that storydiff did not write (${listed}). storydiff replaces that folder on every run, so it stops here ` +
      `instead of deleting them. Pass another --out folder (the default is .storydiff), or move the files away.`,
  );
}

/** Remove a folder that storydiff made; throws, and removes nothing, when it holds anything else. */
export function removeFolder(dir: string): void {
  checkFolder(dir);
  fs.rmSync(dir, { recursive: true, force: true });
}

/** An empty folder at `dir`, marked as storydiff's, in place of the one an earlier run left there. */
export function resetFolder(dir: string): void {
  removeFolder(dir);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, MARKER), MARKER_TEXT);
}
