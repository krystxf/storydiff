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
import path from 'node:path';

import * as Effect from 'effect/Effect';
import { FileSystem } from 'effect/FileSystem';
import * as Schema from 'effect/Schema';
import pixelmatch from 'pixelmatch';
import { PNG } from 'pngjs';

import { elementTargets } from './a11y.ts';
import {
  manifestEntrySchema,
  parseJson,
  decodePng,
  pad,
  storyKey,
  scriptArgs,
  currentFlavor,
  type A11yRule,
  type A11yTotals,
  type CaptureError,
  type ManifestEntry,
  type Platform,
  type ReportItem,
  type Report,
  type DiffStatus,
} from './lib.ts';
import { attempt, Failure, runMain } from './runtime.ts';

const USAGE = 'Usage: diff.ts --captures <dir> --out <dir>';

// The action always sets both variables, to an empty string for an empty input: that means the
// default. Anything else that is not a valid value stops the run, rather than turning every
// comparison into "unchanged" (NaN) or "changed".
const setting = (name: string): string => (process.env[name] ?? '').trim();

const readManifest = Effect.fnUntraced(function* (file: string) {
  return yield* parseJson(Schema.Array(manifestEntrySchema), yield* (yield* FileSystem).readFileString(file), file);
});

/** The captures of the base and of the head, and where the report goes. */
type Dirs = { base: string; head: string; out: string };
/** The captures of one story: a story is in the base, in the head or in both. */
type Pair =
  | { base: ManifestEntry; head?: undefined }
  | { base?: undefined; head: ManifestEntry }
  | { base: ManifestEntry; head: ManifestEntry };
/** How much has to differ. */
type Limits = Pick<Report, 'minPixels' | 'threshold'>;

/** A capture's screenshot as it was read, and where the manifest names it. */
type Shot = { file: string; bytes: Buffer; where: string };

/**
 * A capture's screenshot, checked again here: the captures come from another job's artifact. The
 * manifest must name a plain file in its own folder, and the file must be a regular file (not a
 * link). It must also decode as a PNG (decode()) before anything copies or uploads it.
 */
const readShot = Effect.fnUntraced(function* (dir: string, m: ManifestEntry) {
  const where = `${path.join(dir, 'manifest.json')} (${m.id}, ${m.theme})`;
  const name = m.file;
  if (typeof name !== 'string' || path.basename(name) !== name || name === '.' || name === '..') {
    return yield* new Failure({ message: `${where} names a file outside its folder: ${JSON.stringify(name)}` });
  }
  const file = path.join(dir, name);
  const fs = yield* FileSystem;
  const isFile = yield* fs.lstat(file).pipe(
    Effect.map((info) => info.type === 'File'),
    Effect.orElseSucceed(() => false),
  );
  if (!isFile) return yield* new Failure({ message: `${where} points at a missing file or a link: ${JSON.stringify(name)}` });
  return { file, bytes: Buffer.from(yield* fs.readFile(file)), where } satisfies Shot;
});

const decode = ({ file, bytes, where }: Shot) =>
  Effect.mapError(
    decodePng(bytes),
    (cause) => new Failure({ message: `${where}: ${JSON.stringify(path.basename(file))} is not a valid PNG (${cause.message})`, cause }),
  );

/** The file of a capture's screenshot, once it is known to be a PNG. */
const pngFile = Effect.fnUntraced(function* (dir: string, m: ManifestEntry) {
  const shot = yield* readShot(dir, m);
  yield* decode(shot);
  return shot.file;
});

/** The last chunk of every PNG: a file that was cut short does not end with it. As in packages/cli/src/lib.ts. */
const PNG_END = Buffer.from('0000000049454e44ae426082', 'hex');
const isWholePng = (bytes: Buffer): boolean => bytes.subarray(-PNG_END.length).equals(PNG_END);

/** Every element of a rule, as rule and target. */
const elementKeys = (rule: A11yRule): string[] => elementTargets(rule).map((target) => `${rule.id}\0${JSON.stringify(target)}`);

/**
 * The head's accessibility results (the base's for a removed story), and which violating elements
 * are new: as packages/cli/src/diff.ts does for the web.
 */
function a11yOf({ base: b, head: h }: Pair): { a11y?: ReportItem['a11y'] } {
  const own = (h ?? b).a11y;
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

/** Accessibility, over the screenshots that exist in the head (a removed story has none to fix). */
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

/** What the report calls a story on a platform. */
const namesOf = (platform: Platform, meta: ManifestEntry) => ({
  id: meta.id,
  title: meta.title,
  name: meta.name,
  platform,
  theme: meta.theme,
  // The key names the files and the approvals' record: filename-safe, and still one per story.
  key: storyKey(platform, meta.id, meta.theme),
});

/**
 * What the report says of a story whose capture failed on either side, or undefined. A failed capture says nothing
 * about the story: it is an error of its own, never "added" or "removed", which do not block.
 */
function captureError(platform: Platform, { base: b, head: h }: Pair): CaptureError | undefined {
  const failed = { base: b && !b.file, head: h && !h.file };
  if (!failed.base && !failed.head) return undefined;
  const oneSide = failed.base ? 'base' : 'head';
  const side = failed.base && failed.head ? 'both' : oneSide;
  return { ...namesOf(platform, h ?? b), side, error: (failed.head ? h : b)?.error || 'not captured' };
}

/** What the report says of a story that was captured, with the images it shows copied to `dirs.out`. */
const compareStory = Effect.fnUntraced(function* (
  dirs: Dirs,
  { minPixels, threshold }: Limits,
  stub: ReturnType<typeof namesOf> & Pick<ReportItem, 'file'>,
  pair: Pair,
) {
  const { base: baseDir, head: headDir, out: outDir } = dirs;
  const fs = yield* FileSystem;
  const slug = stub.key;

  if (!pair.head) {
    const before = `${slug}.before.png`;
    yield* fs.copyFile(yield* pngFile(baseDir, pair.base), path.join(outDir, before));
    return { ...stub, status: 'removed', images: { before }, ...a11yOf(pair) } satisfies ReportItem;
  }
  if (!pair.base) {
    const after = `${slug}.after.png`;
    yield* fs.copyFile(yield* pngFile(headDir, pair.head), path.join(outDir, after));
    return { ...stub, status: 'added', images: { after }, ...a11yOf(pair) } satisfies ReportItem;
  }

  const base = yield* readShot(baseDir, pair.base);
  const head = yield* readShot(headDir, pair.head);
  // Most stories are unchanged, and a device writes the same bytes for the same screen: skip decoding them (0.1 s each).
  // Files that are empty or cut short on both sides are not "unchanged": decode() stops the diff for them.
  if (base.bytes.equals(head.bytes) && isWholePng(head.bytes)) {
    return { ...stub, status: 'unchanged', diffPixels: 0, ratio: 0, ...a11yOf(pair) } satisfies ReportItem;
  }
  const { diff, diffPixels, ratio, didSizeChange } = comparePixels(yield* decode(base), yield* decode(head), threshold);

  // With a minimum of 0, any differing pixel counts; identical captures never do.
  if ((diffPixels > 0 && diffPixels >= minPixels) || didSizeChange) {
    const before = `${slug}.before.png`;
    const after = `${slug}.after.png`;
    const dfile = `${slug}.diff.png`;
    yield* fs.copyFile(base.file, path.join(outDir, before));
    yield* fs.copyFile(head.file, path.join(outDir, after));
    yield* fs.writeFile(path.join(outDir, dfile), PNG.sync.write(diff));
    // What the change looks like, for approvals: the story and its head screenshot, byte for byte.
    const look = createHash('sha256').update(stub.key).update('\0').update(head.bytes).digest('hex').slice(0, 16);
    return {
      ...stub,
      status: 'changed',
      diffPixels,
      ratio,
      sizeChanged: didSizeChange,
      images: { before, after, diff: dfile },
      look,
      ...a11yOf(pair),
    } satisfies ReportItem;
  }
  return { ...stub, status: 'unchanged', diffPixels, ratio, ...a11yOf(pair) } satisfies ReportItem;
});

/** MIN_DIFF_PIXELS and PIXELMATCH_THRESHOLD, or their defaults. */
const readLimits = Effect.gen(function* () {
  const minRaw = setting('MIN_DIFF_PIXELS');
  const minPixels = minRaw === '' ? 20 : /^\d+$/.test(minRaw) ? Number(minRaw) : NaN;
  if (!Number.isSafeInteger(minPixels))
    return yield* new Failure({ message: `min-diff-pixels must be a whole number of pixels, 0 or more (got ${JSON.stringify(minRaw)})` });
  const thresholdRaw = setting('PIXELMATCH_THRESHOLD');
  const threshold = thresholdRaw === '' ? 0.03 : Number(thresholdRaw);
  if (!Number.isFinite(threshold) || threshold < 0 || threshold > 1)
    return yield* new Failure({ message: `pixelmatch-threshold must be a number from 0 to 1 (got ${JSON.stringify(thresholdRaw)})` });
  return { minPixels, threshold };
});

const compareCaptures = Effect.gen(function* () {
  const { captures: capturesDir, out: outDir } = yield* scriptArgs({ captures: { type: 'string' }, out: { type: 'string' } }, USAGE);
  if (!capturesDir || !outDir) return yield* new Failure({ message: USAGE });
  const limits = yield* readLimits;

  const fs = yield* FileSystem;
  yield* fs.makeDirectory(outDir, { recursive: true });
  const flavor = yield* attempt(currentFlavor);
  const platforms = yield* Effect.filter(flavor.platforms, (p) => fs.exists(path.join(capturesDir, p)));
  if (!platforms.length) return yield* new Failure({ message: `No platform captures in ${capturesDir}` });

  const items: ReportItem[] = [];
  const errors: CaptureError[] = [];
  for (const platform of platforms) {
    const dirs = { base: path.join(capturesDir, platform, 'base'), head: path.join(capturesDir, platform, 'head'), out: outDir };
    const baseM = yield* readManifest(path.join(dirs.base, 'manifest.json'));
    const headM = yield* readManifest(path.join(dirs.head, 'manifest.json'));
    const key = (m: ManifestEntry): string => `${platform}__${m.id}__${m.theme}`;
    const pairs = new Map<string, Pair>(baseM.map((m) => [key(m), { base: m }]));
    for (const head of headM) {
      const base = pairs.get(key(head))?.base;
      pairs.set(key(head), base ? { base, head } : { head });
    }

    for (const [, pair] of [...pairs].sort(([a], [b]) => (a < b ? -1 : 1))) {
      const { base: b, head: h } = pair;
      const error = captureError(platform, pair);
      if (error) {
        errors.push(error);
        continue;
      }
      // The base's file when the base has the story, as in packages/cli/src/diff.ts. Only the React Native
      // capture looks a file up; the iOS and Android manifests are written by the app's own test.
      const file = flavor.name === 'react-native' && { file: (b ?? h).storyFile ?? null };
      items.push(yield* compareStory(dirs, limits, { ...namesOf(platform, h ?? b), ...file }, pair));
    }
  }

  const totals: Record<DiffStatus, number> = { changed: 0, added: 0, removed: 0, unchanged: 0 };
  for (const it of items) totals[it.status]++;
  const a11yTotals = a11yTotalsOf(items);
  const report: Report = {
    totals,
    ...(a11yTotals && { a11yTotals }),
    items,
    ...(errors.length && { errors }),
    ...limits,
  };
  yield* fs.writeFileString(path.join(outDir, 'report.json'), JSON.stringify(report, null, 2));
  for (const platform of platforms) {
    const counts: Record<string, number> = {};
    for (const i of items) if (i.platform === platform) counts[i.status] = (counts[i.status] ?? 0) + 1;
    console.log(`${platform} diff totals:`, JSON.stringify(counts));
  }
  if (errors.length) console.log(`not captured: ${errors.length} (listed under "errors" in report.json)`);
});

runMain(compareCaptures);
