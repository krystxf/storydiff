// Compare base vs head captures per platform and emit before/after/diff images + report.json.
//
//   node diff.ts --captures <dir> --out <dir>
//
// <captures> holds one folder per platform of the flavor (ios, android or both), each with head/
// and base/ from the platform's capture.ts (screenshots and manifest.json). Every platform is
// compared only with its own base.
//
// Env: STORYDIFF_FLAVOR (ios, android or react-native; required)
//      MIN_DIFF_PIXELS (a whole number, default 20), PIXELMATCH_THRESHOLD (0 to 1, default 0.03);
//      empty means the default

import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import pixelmatch from 'pixelmatch';
import { PNG } from 'pngjs';

import {
  readJson,
  ensureDir,
  readPng,
  writePng,
  pad,
  storyKey,
  parseArgs,
  currentFlavor,
  type A11yRule,
  type A11yTotals,
  type CaptureError,
  type ManifestEntry,
  type ReportItem,
  type Report,
  type DiffStatus,
} from './lib.ts';

const args = parseArgs(process.argv.slice(2));
const capturesDir = args.captures as string | undefined;
const outDir = args.out as string | undefined;

if (!capturesDir || !outDir) {
  console.error('Usage: diff.ts --captures <dir> --out <dir>');
  process.exit(1);
}

// The action always sets both variables, to an empty string for an empty input: that means the
// default. Anything else that is not a valid value stops the run, rather than turning every
// comparison into "unchanged" (NaN) or "changed".
const setting = (name: string): string => (process.env[name] ?? '').trim();
const minRaw = setting('MIN_DIFF_PIXELS');
const minPixels = minRaw === '' ? 20 : /^\d+$/.test(minRaw) ? Number(minRaw) : NaN;
if (!Number.isSafeInteger(minPixels)) {
  console.error(`min-diff-pixels must be a whole number of pixels, 0 or more (got ${JSON.stringify(minRaw)})`);
  process.exit(1);
}
const thresholdRaw = setting('PIXELMATCH_THRESHOLD');
const threshold = thresholdRaw === '' ? 0.03 : Number(thresholdRaw);
if (!Number.isFinite(threshold) || threshold < 0 || threshold > 1) {
  console.error(`pixelmatch-threshold must be a number from 0 to 1 (got ${JSON.stringify(thresholdRaw)})`);
  process.exit(1);
}
ensureDir(outDir);

const platforms = currentFlavor().platforms.filter((p) => fs.existsSync(path.join(capturesDir, p)));
if (!platforms.length) {
  console.error(`No platform captures in ${capturesDir}`);
  process.exit(1);
}

const fail = (message: string): never => {
  console.error(message);
  process.exit(1);
};

/**
 * A capture's screenshot, checked again here: the captures come from another job's artifact. The
 * manifest must name a plain file in its own folder, and the file must be a regular file (not a
 * link) that decodes as a PNG, before anything copies or uploads it.
 */
function screenshot(dir: string, m: ManifestEntry): { file: string; png: PNG } {
  const where = `${path.join(dir, 'manifest.json')} (${m.id}, ${m.theme})`;
  const name = m.file;
  if (typeof name !== 'string' || path.basename(name) !== name || name === '.' || name === '..') {
    return fail(`${where} names a file outside its folder: ${JSON.stringify(name)}`);
  }
  const file = path.join(dir, name);
  if (!fs.lstatSync(file, { throwIfNoEntry: false })?.isFile())
    return fail(`${where} points at a missing file or a link: ${JSON.stringify(name)}`);
  try {
    return { file, png: readPng(file) };
  } catch (err) {
    return fail(`${where}: ${JSON.stringify(name)} is not a valid PNG (${(err as Error).message})`);
  }
}

const nodeKey = (rule: A11yRule, target: unknown): string => `${rule.id}\0${JSON.stringify(target)}`;

/**
 * The head's accessibility results (the base's for a removed story), and which violating elements
 * are new: as packages/cli/src/diff.ts does for the web.
 */
function a11yOf(b?: ManifestEntry, h?: ManifestEntry): { a11y?: ReportItem['a11y'] } {
  const own = (h ?? b)?.a11y;
  if (!own) return {};
  const newViolations: string[] = [];
  let newNodes = 0;
  if (h) {
    // Without base results there is nothing to compare with, unless the story is new.
    const known = b
      ? b.a11y
        ? new Set(b.a11y.violations.flatMap((r) => r.nodes.map((n) => nodeKey(r, n.target))))
        : null
      : new Set<string>();
    if (known) {
      for (const r of own.violations) {
        const fresh = r.nodes.filter((n) => !known.has(nodeKey(r, n.target))).length;
        if (fresh) newViolations.push(r.id);
        newNodes += fresh;
      }
    }
  }
  return { a11y: { violations: own.violations, incomplete: own.incomplete, newViolations, newNodes } };
}

/** What a story looks like, for approvals: its key and its head screenshot, byte for byte. */
const lookOf = (key: string, file: string): string =>
  createHash('sha256').update(key).update('\0').update(fs.readFileSync(file)).digest('hex').slice(0, 16);

const items: ReportItem[] = [];
const errors: CaptureError[] = [];
for (const platform of platforms) {
  const baseDir = path.join(capturesDir, platform, 'base');
  const headDir = path.join(capturesDir, platform, 'head');
  const baseM = readJson<ManifestEntry[]>(path.join(baseDir, 'manifest.json'));
  const headM = readJson<ManifestEntry[]>(path.join(headDir, 'manifest.json'));
  const key = (m: ManifestEntry): string => `${platform}__${m.id}__${m.theme}`;
  const baseMap = new Map(baseM.map((m) => [key(m), m]));
  const headMap = new Map(headM.map((m) => [key(m), m]));
  const keys = [...new Set([...baseMap.keys(), ...headMap.keys()])].sort();

  for (const k of keys) {
    const b = baseMap.get(k);
    const h = headMap.get(k);
    const meta = (h ?? b)!;
    // The key names the files and the approvals' record: filename-safe, and still one per story.
    const slug = storyKey(platform, meta.id, meta.theme);
    const stub = { id: meta.id, title: meta.title, name: meta.name, platform, theme: meta.theme, key: slug };

    // A head that could not be captured says nothing about the story: it is an error of its own,
    // never "removed", which does not block. A failed base is no error: the pull request cannot
    // repair it, so the story is handled like one without a base, and says why.
    const isBaseFailed = b !== undefined && !b.file;
    if (h && !h.file) {
      errors.push({ ...stub, side: isBaseFailed ? 'both' : 'head', error: h.error || 'not captured' });
      continue;
    }
    const baseError = isBaseFailed ? { baseError: b.error || 'not captured' } : {};

    if (b && !h) {
      if (isBaseFailed) {
        items.push({ ...stub, status: 'removed', ...baseError });
        continue;
      }
      const before = `${slug}.before.png`;
      fs.copyFileSync(screenshot(baseDir, b).file, path.join(outDir, before));
      items.push({ ...stub, status: 'removed', images: { before }, ...a11yOf(b, undefined) });
      continue;
    }
    if (h && (!b || isBaseFailed)) {
      const after = `${slug}.after.png`;
      const { file } = screenshot(headDir, h);
      fs.copyFileSync(file, path.join(outDir, after));
      const look = isBaseFailed ? { look: lookOf(slug, file) } : {};
      items.push({ ...stub, status: 'added', images: { after }, ...baseError, ...look, ...a11yOf(b, h) });
      continue;
    }

    const base = screenshot(baseDir, b!);
    const head = screenshot(headDir, h!);
    const [bp, hp] = [base.png, head.png];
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
    const ratio = diffPixels / (w * ht);
    const sizeChanged = bp.width !== hp.width || bp.height !== hp.height;

    // With a minimum of 0, any differing pixel counts; identical captures never do.
    if ((diffPixels > 0 && diffPixels >= minPixels) || sizeChanged) {
      const before = `${slug}.before.png`;
      const after = `${slug}.after.png`;
      const dfile = `${slug}.diff.png`;
      fs.copyFileSync(base.file, path.join(outDir, before));
      fs.copyFileSync(head.file, path.join(outDir, after));
      writePng(diff, path.join(outDir, dfile));
      items.push({
        ...stub,
        status: 'changed',
        diffPixels,
        ratio,
        sizeChanged,
        images: { before, after, diff: dfile },
        look: lookOf(slug, head.file),
        ...a11yOf(b, h),
      });
    } else {
      items.push({ ...stub, status: 'unchanged', diffPixels, ratio, ...a11yOf(b, h) });
    }
  }
}

const totals: Record<DiffStatus, number> = { changed: 0, added: 0, removed: 0, unchanged: 0 };
for (const it of items) totals[it.status]++;
// Accessibility, over the screenshots that exist in the head (a removed story has none to fix).
let a11yTotals: A11yTotals | undefined;
for (const it of items) {
  if (!it.a11y || it.status === 'removed') continue;
  a11yTotals ??= { stories: 0, violations: 0, new: 0 };
  const nodes = it.a11y.violations.reduce((n, r) => n + r.nodes.length, 0);
  if (nodes) a11yTotals.stories++;
  a11yTotals.violations += nodes;
  a11yTotals.new += it.a11y.newNodes;
}
const report: Report = {
  totals,
  ...(a11yTotals && { a11yTotals }),
  items,
  ...(errors.length && { errors }),
  minPixels,
  threshold,
};
fs.writeFileSync(path.join(outDir, 'report.json'), JSON.stringify(report, null, 2));
for (const platform of platforms) {
  const counts: Record<string, number> = {};
  for (const i of items) if (i.platform === platform) counts[i.status] = (counts[i.status] ?? 0) + 1;
  console.log(`${platform} diff totals:`, JSON.stringify(counts));
}
if (errors.length) console.log(`not captured: ${errors.length} (listed under "errors" in report.json)`);
