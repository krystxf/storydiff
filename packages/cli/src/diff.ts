// Compare two capture dirs (base vs head) and emit before/after/diff images + report.json.
//
//   node diff.ts --base <dir> --head <dir> --out <dir> [--unchanged-screenshots]
//
// Env: MIN_DIFF_PIXELS (default 20), PIXELMATCH_THRESHOLD (default 0.03); empty means the default
//      and anything else that is not a number in range stops the diff
//      STORYDIFF_CAPTURE (JSON, from the CLI: the platform, and for stories on a device which ones and
//                         why they have no accessibility results)

import path from 'node:path';
import { stripVTControlCharacters } from 'node:util';

import * as Effect from 'effect/Effect';
import { FileSystem } from 'effect/FileSystem';
import pixelmatch from 'pixelmatch';
import { PNG } from 'pngjs';

import { isWholePng, readManifest, pad, storyKey, elementTargets, scriptArgs, minDiffPixelsOf, thresholdOf, decodeJson } from './lib.ts';
import {
  captureInfoSchema,
  type CaptureError,
  type ManifestEntry,
  type ReportItem,
  type A11yRule,
  type A11yTotals,
  type Report,
  type DiffStatus,
} from './report.ts';
import { attempt, Failure, runMain } from './runtime.ts';

const USAGE = 'Usage: diff.ts --base <dir> --head <dir> --out <dir> [--unchanged-screenshots]';

/** The captures of the base and of the head, and where the report goes. */
type Dirs = { base: string; head: string; out: string };
/** How much has to differ. */
type Limits = Pick<Report, 'minPixels' | 'threshold'>;

/** A story whose capture succeeded: it has a screenshot. */
type Captured = ManifestEntry & { file: string };
const isCaptured = (m: ManifestEntry): m is Captured => Boolean(m.file);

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
  let a11yTotals: { stories: number; violations: number; new: number } | undefined;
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
  return before || after ? { snapshots: { ...(before && { before }), ...(after && { after }) } } : {};
});

/** The captures of one side by story, device and theme. */
function capturesOf(all: readonly ManifestEntry[]) {
  const key = (m: ManifestEntry): string => `${m.id}__${m.device ?? ''}__${m.theme}`;
  return {
    captured: new Map(all.filter(isCaptured).map((m) => [key(m), m])),
    // A capture that failed on either side (a timeout, a crash) says nothing about the story: it is an
    // error of its own, never "added" or "removed" (which would pass a check that fails on changes).
    failed: new Map(all.filter((m) => !isCaptured(m)).map((m) => [key(m), m])),
  };
}

/** What the report says of a story that failed on the base, the head or both. */
function captureError(m: ManifestEntry, side: CaptureError['side']): CaptureError {
  return {
    key: storyKey(m.id, m.theme, m.device),
    id: m.id,
    title: m.title,
    name: m.name,
    theme: m.theme,
    device: m.device,
    side,
    // Playwright colours parts of its messages for a terminal.
    error: stripVTControlCharacters(m.error || 'not captured'),
  };
}

/** What every story of the report has. The key names its files and the report's link to it: filename-safe, and still one per story, device and theme. */
const itemOf = ({ id, title, name, theme, device }: Captured, file: string | undefined) => ({
  id,
  title,
  name,
  theme,
  device,
  key: storyKey(id, theme, device),
  file: file ?? null,
});

const removedStory = Effect.fnUntraced(function* (dirs: Dirs, b: Captured) {
  const fs = yield* FileSystem;
  const item = itemOf(b, b.storyFile);
  const before = `${item.key}.before.png`;
  yield* fs.copyFile(path.join(dirs.base, b.file), path.join(dirs.out, before));
  return {
    ...item,
    status: 'removed',
    images: { before },
    ...(yield* snapshotsOf(dirs, item.key, b, undefined)),
    ...a11yOf(b, undefined),
  } satisfies ReportItem;
});

const addedStory = Effect.fnUntraced(function* (dirs: Dirs, h: Captured) {
  const fs = yield* FileSystem;
  const item = itemOf(h, h.storyFile);
  const after = `${item.key}.after.png`;
  yield* fs.copyFile(path.join(dirs.head, h.file), path.join(dirs.out, after));
  return {
    ...item,
    status: 'added',
    images: { after },
    ...(yield* snapshotsOf(dirs, item.key, undefined, h)),
    ...a11yOf(undefined, h),
  } satisfies ReportItem;
});

/** What the report says of a story that both sides have, with the images it shows copied to `dirs.out`. */
const compareStory = Effect.fnUntraced(function* (
  dirs: Dirs,
  { minPixels, threshold }: Limits,
  shouldKeepUnchanged: boolean,
  b: Captured,
  h: Captured,
) {
  const fs = yield* FileSystem;
  // The base's file: the head's index is the pull request's own word.
  const item = itemOf(h, b.storyFile);
  const [baseFile, headFile] = [path.join(dirs.base, b.file), path.join(dirs.head, h.file)];
  const { diff, diffPixels, ratio, didSizeChange } = yield* compareFiles(baseFile, headFile, threshold);

  // Some pixel must differ: with --min-diff-pixels 0, 0 >= 0 would make every story "changed".
  if (diff && ((diffPixels > 0 && diffPixels >= minPixels) || didSizeChange)) {
    const before = `${item.key}.before.png`;
    const after = `${item.key}.after.png`;
    const dfile = `${item.key}.diff.png`;
    yield* fs.copyFile(baseFile, path.join(dirs.out, before));
    yield* fs.copyFile(headFile, path.join(dirs.out, after));
    yield* fs.writeFile(path.join(dirs.out, dfile), PNG.sync.write(diff));
    return {
      ...item,
      status: 'changed',
      diffPixels,
      ratio,
      sizeChanged: didSizeChange,
      images: { before, after, diff: dfile },
      ...(yield* snapshotsOf(dirs, item.key, b, h)),
      ...a11yOf(b, h),
    } satisfies ReportItem;
  }
  // No images, which is the size saved; the snapshot is small (its CSS is shared) and lets the report show the story.
  // Without a snapshot (React Native) only a screenshot can show it: the head's, if asked for, and always for a
  // story with accessibility issues, to outline them on.
  const snapshots = yield* snapshotsOf(dirs, item.key, undefined, h);
  let images: { images?: { after: string } } = {};
  if (!snapshots.snapshots && (shouldKeepUnchanged || h.a11y?.violations.length)) {
    const after = `${item.key}.after.png`;
    images = { images: { after } };
    yield* fs.copyFile(headFile, path.join(dirs.out, after));
  }
  return { ...item, status: 'unchanged', diffPixels, ratio, ...images, ...snapshots, ...a11yOf(b, h) } satisfies ReportItem;
});

const compareCaptures = Effect.gen(function* () {
  const args = yield* scriptArgs(
    { base: { type: 'string' }, head: { type: 'string' }, out: { type: 'string' }, 'unchanged-screenshots': { type: 'boolean' } },
    USAGE,
  );
  const { base: baseDir, head: headDir, out: outDir } = args;
  if (!baseDir || !headDir || !outDir) return yield* new Failure({ message: USAGE });
  const minPixels = yield* attempt(() => minDiffPixelsOf(process.env.MIN_DIFF_PIXELS, 'MIN_DIFF_PIXELS'));
  const threshold = yield* attempt(() => thresholdOf(process.env.PIXELMATCH_THRESHOLD, 'PIXELMATCH_THRESHOLD'));
  const fs = yield* FileSystem;
  yield* fs.makeDirectory(outDir, { recursive: true });
  const shouldKeepUnchanged = args['unchanged-screenshots'] === true;

  const base = capturesOf(yield* readManifest(baseDir));
  const headManifest = yield* readManifest(headDir);
  // Every story would count as removed, which blocks nothing. The CLI stops before this.
  if (!headManifest.length)
    return yield* new Failure({
      message: 'No stories found in the pull request: check the `stories` globs in .storybook/main and --ignore-story-names.',
    });
  const head = capturesOf(headManifest);
  const keys = [...new Set([...base.captured.keys(), ...head.captured.keys(), ...base.failed.keys(), ...head.failed.keys()])].sort();
  const dirs = { base: baseDir, head: headDir, out: outDir };
  const items: ReportItem[] = [];
  const errors: CaptureError[] = [];
  for (const k of keys) {
    const fb = base.failed.get(k);
    const fh = head.failed.get(k);
    const failed = fh ?? fb;
    const b = base.captured.get(k);
    const h = head.captured.get(k);
    // The base's screenshot can be of the error screen of a story that threw.
    if (failed) errors.push(captureError(failed, !fh ? 'base' : fb || b?.error ? 'both' : 'head'));
    else if (b && h) items.push(yield* compareStory(dirs, { minPixels, threshold }, shouldKeepUnchanged, b, h));
    else if (b) items.push(yield* removedStory(dirs, b));
    else if (h) items.push(yield* addedStory(dirs, h));
  }

  const totals: Record<DiffStatus, number> = { changed: 0, added: 0, removed: 0, unchanged: 0 };
  for (const it of items) totals[it.status]++;
  const a11yTotals = a11yTotalsOf(items);
  const captured = yield* decodeJson('STORYDIFF_CAPTURE', process.env.STORYDIFF_CAPTURE || '{}', captureInfoSchema).pipe(
    Effect.map(({ a11yNote, ...info }) => ({ ...info, ...(!a11yTotals && a11yNote && { a11yNote }) })),
    Effect.catch((e) => Effect.sync(() => console.warn(e.message))), // not worth failing the diff for
  );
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
