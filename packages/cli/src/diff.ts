/* oxlint-disable typescript/no-unsafe-type-assertion */
// Compare two capture dirs (base vs head) and emit before/after/diff images + report.json.
//
//   node diff.ts --base <dir> --head <dir> --out <dir> [--unchanged-screenshots]
//
// Env: MIN_DIFF_PIXELS (default 20), PIXELMATCH_THRESHOLD (default 0.1); empty means the default
//      and anything else that is not a number in range stops the diff
//      STORYDIFF_CAPTURE (JSON, from the CLI: the platform, and the device of a React Native run and
//                         why its stories have no accessibility results)

import fs from 'node:fs';
import path from 'node:path';
import { stripVTControlCharacters } from 'node:util';

import pixelmatch from 'pixelmatch';
import { PNG } from 'pngjs';

import { isWholePng } from './base-cache.ts';
import {
  readJson,
  ensureDir,
  writePng,
  pad,
  storyKey,
  elementTargets,
  scriptArgs,
  minDiffPixelsOf,
  thresholdOf,
  type CaptureError,
  type ManifestEntry,
  type ReportItem,
  type A11yRule,
  type A11yTotals,
  type DiffSnapshots,
  type Report,
  type DiffStatus,
} from './lib.ts';

const USAGE = 'Usage: diff.ts --base <dir> --head <dir> --out <dir> [--unchanged-screenshots]';
const args = scriptArgs(
  { base: { type: 'string' }, head: { type: 'string' }, out: { type: 'string' }, 'unchanged-screenshots': { type: 'boolean' } },
  USAGE,
);
const { base: baseDir, head: headDir, out: outDir } = args;
if (!baseDir || !headDir || !outDir) {
  console.error(USAGE);
  process.exit(1);
}
let minPixels: number;
let threshold: number;
try {
  minPixels = minDiffPixelsOf(process.env.MIN_DIFF_PIXELS);
  threshold = thresholdOf(process.env.PIXELMATCH_THRESHOLD);
} catch (e) {
  console.error((e as Error).message);
  process.exit(1);
}
ensureDir(outDir);
const shouldKeepUnchanged = args['unchanged-screenshots'] === true;

const baseAll = readJson<ManifestEntry[]>(path.join(baseDir, 'manifest.json'));
const headAll = readJson<ManifestEntry[]>(path.join(headDir, 'manifest.json'));
const key = (m: ManifestEntry): string => `${m.id}__${m.theme}`;
const baseMap = new Map(baseAll.filter((m) => m.file).map((m) => [key(m), m]));
const headMap = new Map(headAll.filter((m) => m.file).map((m) => [key(m), m]));
// A capture that failed on either side (a timeout, a crash) says nothing about the story: it is an
// error of its own, never "added" or "removed" (which would pass a check that fails on changes).
const baseFailed = new Map(baseAll.filter((m) => !m.file).map((m) => [key(m), m]));
const headFailed = new Map(headAll.filter((m) => !m.file).map((m) => [key(m), m]));
const keys = [...new Set([...baseMap.keys(), ...headMap.keys(), ...baseFailed.keys(), ...headFailed.keys()])].sort();

/** Copy a capture's snapshot (if it has one) next to the images, as <key>.<side>.snapshot.json. */
function copySnapshot(dir: string, m: ManifestEntry | undefined, name: string): string | undefined {
  if (!m?.snapshot || !fs.existsSync(path.join(dir, m.snapshot))) return undefined;
  fs.copyFileSync(path.join(dir, m.snapshot), path.join(outDir!, name));
  return name;
}
function snapshotsOf(name: string, b?: ManifestEntry, h?: ManifestEntry): { snapshots?: DiffSnapshots } {
  const before = copySnapshot(baseDir!, b, `${name}.before.snapshot.json`);
  const after = copySnapshot(headDir!, h, `${name}.after.snapshot.json`);
  return before || after ? { snapshots: { ...(before && { before }), ...(after && { after }) } } : {};
}

/** Every element of a rule, as rule and target. */
const elementKeys = (rule: A11yRule): string[] => elementTargets(rule).map((target) => `${rule.id}\0${JSON.stringify(target)}`);

/** The head's results (the base's for a removed story), and which violated elements are new. */
function a11yOf(b?: ManifestEntry, h?: ManifestEntry): { a11y?: ReportItem['a11y'] } {
  const own = (h ?? b)?.a11y;
  if (!own) return {};
  const newViolations: string[] = [];
  let newNodes = 0;
  if (h) {
    // Without base results there is nothing to compare with, unless the story is new.
    const known = b ? (b.a11y ? new Set(b.a11y.violations.flatMap(elementKeys)) : null) : new Set<string>();
    if (known) {
      for (const r of own.violations) {
        const fresh = elementKeys(r).filter((key) => !known.has(key)).length;
        if (fresh) newViolations.push(r.id);
        newNodes += fresh;
      }
    }
  }
  return { a11y: { violations: own.violations, incomplete: own.incomplete, newViolations, newNodes } };
}

/** The pixels that differ between two screenshots, padded to the larger size, and the diff image. */
function compare(bFile: string, hFile: string): { diff?: PNG; diffPixels: number; ratio: number; didSizeChange: boolean } {
  const [bBytes, hBytes] = [fs.readFileSync(bFile), fs.readFileSync(hFile)];
  // Chromium writes the same bytes for an unchanged story: skip decoding them (0.1 s or more for a full window).
  // Files that are empty or cut short on both sides are not "unchanged": the decoder stops the diff for them.
  if (bBytes.equals(hBytes) && isWholePng(hBytes)) return { diffPixels: 0, ratio: 0, didSizeChange: false };
  const bp = PNG.sync.read(bBytes);
  const hp = PNG.sync.read(hBytes);
  const w = Math.max(bp.width, hp.width);
  const ht = Math.max(bp.height, hp.height);
  const bb = bp.width === w && bp.height === ht ? bp : pad(bp, w, ht);
  const hh = hp.width === w && hp.height === ht ? hp : pad(hp, w, ht);
  const diff = new PNG({ width: w, height: ht });
  const diffPixels = pixelmatch(bb.data, hh.data, diff.data, w, ht, {
    threshold,
    includeAA: false,
    alpha: 0.4,
  });
  return { diff, diffPixels, ratio: diffPixels / (w * ht), didSizeChange: bp.width !== hp.width || bp.height !== hp.height };
}

const items: ReportItem[] = [];
const errors: CaptureError[] = [];
for (const k of keys) {
  const fb = baseFailed.get(k);
  const fh = headFailed.get(k);
  if (fb || fh) {
    const m = (fh ?? fb)!;
    errors.push({
      key: storyKey(m.id, m.theme),
      id: m.id,
      title: m.title,
      name: m.name,
      theme: m.theme,
      side: fb && fh ? 'both' : fb ? 'base' : 'head',
      // Playwright colours parts of its messages for a terminal.
      error: stripVTControlCharacters(m.error || 'not captured'),
    });
    continue;
  }
  const b = baseMap.get(k);
  const h = headMap.get(k);
  const meta = (h ?? b)!;
  // The key names the files and the report's link to the story: filename-safe, and still one per story and theme.
  const slug = storyKey(meta.id, meta.theme);
  // The base's file when the base has the story: the head's index is the pull request's own word.
  const file = (b ?? h)?.storyFile ?? null;
  const stub = { id: meta.id, title: meta.title, name: meta.name, theme: meta.theme, key: slug, file };

  if (b && !h) {
    const before = `${slug}.before.png`;
    fs.copyFileSync(path.join(baseDir, b.file!), path.join(outDir, before));
    items.push({ ...stub, status: 'removed', images: { before }, ...snapshotsOf(slug, b, undefined), ...a11yOf(b, undefined) });
    continue;
  }
  if (!b && h) {
    const after = `${slug}.after.png`;
    fs.copyFileSync(path.join(headDir, h.file!), path.join(outDir, after));
    items.push({ ...stub, status: 'added', images: { after }, ...snapshotsOf(slug, undefined, h), ...a11yOf(undefined, h) });
    continue;
  }

  const { diff, diffPixels, ratio, didSizeChange } = compare(path.join(baseDir, b!.file!), path.join(headDir, h!.file!));

  // Some pixel must differ: with --min-diff-pixels 0, 0 >= 0 would make every story "changed".
  if ((diffPixels > 0 && diffPixels >= minPixels) || didSizeChange) {
    const before = `${slug}.before.png`;
    const after = `${slug}.after.png`;
    const dfile = `${slug}.diff.png`;
    fs.copyFileSync(path.join(baseDir, b!.file!), path.join(outDir, before));
    fs.copyFileSync(path.join(headDir, h!.file!), path.join(outDir, after));
    writePng(diff!, path.join(outDir, dfile));
    items.push({
      ...stub,
      status: 'changed',
      diffPixels,
      ratio,
      sizeChanged: didSizeChange,
      images: { before, after, diff: dfile },
      ...snapshotsOf(slug, b, h),
      ...a11yOf(b, h),
    });
  } else {
    // No images, which is the size saved; the snapshot is small (its CSS is shared) and lets the report show the story.
    // Without a snapshot (React Native) only a screenshot can show it: the head's, if asked for, and always for a
    // story with accessibility issues, to outline them on.
    const snapshots = snapshotsOf(slug, undefined, h);
    let images: { images?: { after: string } } = {};
    if (!snapshots.snapshots && (shouldKeepUnchanged || h!.a11y?.violations.length)) {
      images = { images: { after: `${slug}.after.png` } };
      fs.copyFileSync(path.join(headDir, h!.file!), path.join(outDir, images.images!.after));
    }
    items.push({ ...stub, status: 'unchanged', diffPixels, ratio, ...images, ...snapshots, ...a11yOf(b, h) });
  }
}

const totals: Record<DiffStatus, number> = { changed: 0, added: 0, removed: 0, unchanged: 0 };
for (const it of items) totals[it.status]++;

// Accessibility, over the stories that exist in the head (a removed story has none to fix).
let a11yTotals: A11yTotals | undefined;
for (const it of items) {
  if (!it.a11y || it.status === 'removed') continue;
  a11yTotals ??= { stories: 0, violations: 0, new: 0 };
  const nodes = it.a11y.violations.reduce((n, r) => n + elementTargets(r).length, 0);
  if (nodes) a11yTotals.stories++;
  a11yTotals.violations += nodes;
  a11yTotals.new += it.a11y.newNodes;
}
let captured: Pick<Report, 'platform' | 'device' | 'a11yNote'> = {};
try {
  const { platform, device, a11yNote } = JSON.parse(process.env.STORYDIFF_CAPTURE || '{}') as Pick<
    Report,
    'platform' | 'device' | 'a11yNote'
  >;
  captured = { ...(platform && { platform }), ...(device && { device }), ...(!a11yTotals && a11yNote && { a11yNote }) };
} catch {
  // not worth failing the diff for
}
// errors only when there are some: a report without them keeps the shape it always had.
const report: Report = {
  ...captured,
  totals,
  ...(a11yTotals && { a11yTotals }),
  items,
  ...(errors.length && { errors }),
  minPixels,
  threshold,
};
fs.writeFileSync(path.join(outDir, 'report.json'), JSON.stringify(report, null, 2));
console.log('diff totals:', JSON.stringify(totals));
if (errors.length) console.log(`not captured: ${errors.length} (listed under "errors" in report.json)`);
