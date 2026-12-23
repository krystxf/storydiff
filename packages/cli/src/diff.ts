/* oxlint-disable typescript/no-unsafe-type-assertion */
// Compare two capture dirs (base vs head) and emit before/after/diff images + report.json.
//
//   node diff.ts --base <dir> --head <dir> --out <dir> [--unchanged-screenshots]
//
// Env: MIN_DIFF_PIXELS (default 20), PIXELMATCH_THRESHOLD (default 0.1); empty means the default
//      and anything else that is not a number in range stops the diff
//      STORYDIFF_CAPTURE (JSON, from the CLI: the platform, and the device of a React Native run and
//                         why its stories have no accessibility results)

import path from 'node:path';
import { stripVTControlCharacters } from 'node:util';

import * as Effect from 'effect/Effect';
import { FileSystem } from 'effect/FileSystem';
import pixelmatch from 'pixelmatch';
import { PNG } from 'pngjs';

import { isWholePng } from './base-cache.ts';
import {
  readJson,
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
import { attempt, Failure, runMain } from './runtime.ts';

const USAGE = 'Usage: diff.ts --base <dir> --head <dir> --out <dir> [--unchanged-screenshots]';

/** The captures of the base and of the head, and where the report goes. */
type Dirs = { base: string; head: string; out: string };
/** How much has to differ. */
type Limits = Pick<Report, 'minPixels' | 'threshold'>;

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

/** Accessibility, over the stories that exist in the head (a removed story has none to fix). */
function a11yTotalsOf(items: ReportItem[]): A11yTotals | undefined {
  let a11yTotals: A11yTotals | undefined;
  for (const it of items) {
    if (!it.a11y || it.status === 'removed') continue;
    a11yTotals ??= { stories: 0, violations: 0, new: 0 };
    const nodes = it.a11y.violations.reduce((n, r) => n + elementTargets(r).length, 0);
    if (nodes) a11yTotals.stories++;
    a11yTotals.violations += nodes;
    a11yTotals.new += it.a11y.newNodes;
  }
  return a11yTotals;
}

/** The pixels that differ between two screenshots, padded to the larger size, and the diff image. */
function comparePixels(bp: PNG, hp: PNG, threshold: number) {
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

/** comparePixels() of two files. There is no diff image when they are the same. */
const compareFiles = Effect.fnUntraced(function* (bFile: string, hFile: string, threshold: number) {
  const fs = yield* FileSystem;
  const [bBytes, hBytes] = [Buffer.from(yield* fs.readFile(bFile)), Buffer.from(yield* fs.readFile(hFile))];
  // Chromium writes the same bytes for an unchanged story: skip decoding them (0.1 s or more for a full window).
  // Files that are empty or cut short on both sides are not "unchanged": the decoder stops the diff for them.
  if (bBytes.equals(hBytes) && isWholePng(hBytes)) return { diff: undefined, diffPixels: 0, ratio: 0, didSizeChange: false };
  const bp = yield* attempt(() => PNG.sync.read(bBytes));
  const hp = yield* attempt(() => PNG.sync.read(hBytes));
  return comparePixels(bp, hp, threshold);
});

/** Copy a capture's snapshot (if it has one) next to the images, as <key>.<side>.snapshot.json. */
const copySnapshot = Effect.fnUntraced(function* (dir: string, m: ManifestEntry | undefined, outDir: string, name: string) {
  const fs = yield* FileSystem;
  if (!m?.snapshot || !(yield* fs.exists(path.join(dir, m.snapshot)))) return undefined;
  yield* fs.copyFile(path.join(dir, m.snapshot), path.join(outDir, name));
  return name;
});

const snapshotsOf = Effect.fnUntraced(function* (dirs: Dirs, name: string, b?: ManifestEntry, h?: ManifestEntry) {
  const before = yield* copySnapshot(dirs.base, b, dirs.out, `${name}.before.snapshot.json`);
  const after = yield* copySnapshot(dirs.head, h, dirs.out, `${name}.after.snapshot.json`);
  const snapshots: DiffSnapshots = { ...(before && { before }), ...(after && { after }) };
  return before || after ? { snapshots } : {};
});

/** The captures of one side by story and theme. */
function capturesOf(all: ManifestEntry[]) {
  const key = (m: ManifestEntry): string => `${m.id}__${m.theme}`;
  return {
    captured: new Map(all.filter((m) => m.file).map((m) => [key(m), m])),
    // A capture that failed on either side (a timeout, a crash) says nothing about the story: it is an
    // error of its own, never "added" or "removed" (which would pass a check that fails on changes).
    failed: new Map(all.filter((m) => !m.file).map((m) => [key(m), m])),
  };
}

/** What the report says of a story that failed on the base, the head or both. */
function captureError(fb?: ManifestEntry, fh?: ManifestEntry): CaptureError {
  const m = (fh ?? fb)!;
  return {
    key: storyKey(m.id, m.theme),
    id: m.id,
    title: m.title,
    name: m.name,
    theme: m.theme,
    side: fb && fh ? 'both' : fb ? 'base' : 'head',
    // Playwright colours parts of its messages for a terminal.
    error: stripVTControlCharacters(m.error || 'not captured'),
  };
}

/** What the report says of a story that was captured, with the images it shows copied to `dirs.out`. */
const compareStory = Effect.fnUntraced(function* (
  dirs: Dirs,
  { minPixels, threshold }: Limits,
  shouldKeepUnchanged: boolean,
  b?: ManifestEntry,
  h?: ManifestEntry,
) {
  const { base: baseDir, head: headDir, out: outDir } = dirs;
  const fs = yield* FileSystem;
  const meta = (h ?? b)!;
  // The key names the files and the report's link to the story: filename-safe, and still one per story and theme.
  const slug = storyKey(meta.id, meta.theme);
  // The base's file when the base has the story: the head's index is the pull request's own word.
  const file = (b ?? h)?.storyFile ?? null;
  const stub = { id: meta.id, title: meta.title, name: meta.name, theme: meta.theme, key: slug, file };

  if (b && !h) {
    const before = `${slug}.before.png`;
    yield* fs.copyFile(path.join(baseDir, b.file!), path.join(outDir, before));
    return {
      ...stub,
      status: 'removed',
      images: { before },
      ...(yield* snapshotsOf(dirs, slug, b, undefined)),
      ...a11yOf(b, undefined),
    } satisfies ReportItem;
  }
  if (!b && h) {
    const after = `${slug}.after.png`;
    yield* fs.copyFile(path.join(headDir, h.file!), path.join(outDir, after));
    return {
      ...stub,
      status: 'added',
      images: { after },
      ...(yield* snapshotsOf(dirs, slug, undefined, h)),
      ...a11yOf(undefined, h),
    } satisfies ReportItem;
  }

  const { diff, diffPixels, ratio, didSizeChange } = yield* compareFiles(
    path.join(baseDir, b!.file!),
    path.join(headDir, h!.file!),
    threshold,
  );

  // Some pixel must differ: with --min-diff-pixels 0, 0 >= 0 would make every story "changed".
  if ((diffPixels > 0 && diffPixels >= minPixels) || didSizeChange) {
    const before = `${slug}.before.png`;
    const after = `${slug}.after.png`;
    const dfile = `${slug}.diff.png`;
    yield* fs.copyFile(path.join(baseDir, b!.file!), path.join(outDir, before));
    yield* fs.copyFile(path.join(headDir, h!.file!), path.join(outDir, after));
    yield* fs.writeFile(path.join(outDir, dfile), PNG.sync.write(diff!));
    return {
      ...stub,
      status: 'changed',
      diffPixels,
      ratio,
      sizeChanged: didSizeChange,
      images: { before, after, diff: dfile },
      ...(yield* snapshotsOf(dirs, slug, b, h)),
      ...a11yOf(b, h),
    } satisfies ReportItem;
  }
  // No images, which is the size saved; the snapshot is small (its CSS is shared) and lets the report show the story.
  // Without a snapshot (React Native) only a screenshot can show it: the head's, if asked for, and always for a
  // story with accessibility issues, to outline them on.
  const snapshots = yield* snapshotsOf(dirs, slug, undefined, h);
  let images: { images?: { after: string } } = {};
  if (!snapshots.snapshots && (shouldKeepUnchanged || h!.a11y?.violations.length)) {
    images = { images: { after: `${slug}.after.png` } };
    yield* fs.copyFile(path.join(headDir, h!.file!), path.join(outDir, images.images!.after));
  }
  return { ...stub, status: 'unchanged', diffPixels, ratio, ...images, ...snapshots, ...a11yOf(b, h) } satisfies ReportItem;
});

const compareCaptures = Effect.gen(function* () {
  const args = yield* scriptArgs(
    { base: { type: 'string' }, head: { type: 'string' }, out: { type: 'string' }, 'unchanged-screenshots': { type: 'boolean' } },
    USAGE,
  );
  const { base: baseDir, head: headDir, out: outDir } = args;
  if (!baseDir || !headDir || !outDir) return yield* new Failure({ message: USAGE });
  const minPixels = yield* attempt(() => minDiffPixelsOf(process.env.MIN_DIFF_PIXELS));
  const threshold = yield* attempt(() => thresholdOf(process.env.PIXELMATCH_THRESHOLD));
  const fs = yield* FileSystem;
  yield* fs.makeDirectory(outDir, { recursive: true });
  const shouldKeepUnchanged = args['unchanged-screenshots'] === true;

  const baseAll = yield* readJson<ManifestEntry[]>(path.join(baseDir, 'manifest.json'));
  const headAll = yield* readJson<ManifestEntry[]>(path.join(headDir, 'manifest.json'));
  const base = capturesOf(baseAll);
  const head = capturesOf(headAll);
  const keys = [...new Set([...base.captured.keys(), ...head.captured.keys(), ...base.failed.keys(), ...head.failed.keys()])].sort();
  const dirs = { base: baseDir, head: headDir, out: outDir };
  const items: ReportItem[] = [];
  const errors: CaptureError[] = [];
  for (const k of keys) {
    const fb = base.failed.get(k);
    const fh = head.failed.get(k);
    if (fb || fh) errors.push(captureError(fb, fh));
    else items.push(yield* compareStory(dirs, { minPixels, threshold }, shouldKeepUnchanged, base.captured.get(k), head.captured.get(k)));
  }

  const totals: Record<DiffStatus, number> = { changed: 0, added: 0, removed: 0, unchanged: 0 };
  for (const it of items) totals[it.status]++;
  const a11yTotals = a11yTotalsOf(items);
  const captured = yield* attempt(() => {
    const { platform, device, a11yNote } = JSON.parse(process.env.STORYDIFF_CAPTURE || '{}') as Pick<
      Report,
      'platform' | 'device' | 'a11yNote'
    >;
    return { ...(platform && { platform }), ...(device && { device }), ...(!a11yTotals && a11yNote && { a11yNote }) };
  }).pipe(Effect.orElseSucceed(() => ({}))); // not worth failing the diff for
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
  yield* fs.writeFileString(path.join(outDir, 'report.json'), JSON.stringify(report, null, 2));
  console.log('diff totals:', JSON.stringify(totals));
  if (errors.length) console.log(`not captured: ${errors.length} (listed under "errors" in report.json)`);
});

runMain(compareCaptures);
