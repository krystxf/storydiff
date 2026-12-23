import fs from 'node:fs';
import { parseArgs, type ParseArgsOptionsConfig } from 'node:util';

import * as Effect from 'effect/Effect';
import { FileSystem } from 'effect/FileSystem';
import { PNG } from 'pngjs';

import { messageOf } from './errors.ts';
import type { Platform } from './platforms.ts';
import { Failure } from './runtime.ts';

export * from './platforms.ts';
export * from './story-key.ts';

export type Story = {
  id: string;
  title: string;
  name: string;
};

/**
 * One line of the manifest.json next to the screenshots: written by the XCTest (ios), by
 * StoryCapture's instrumented test (android) or by react-native's capture.ts.
 */
export type ManifestEntry = {
  platform: Platform;
  theme: string;
  /** The screenshot. */
  file: string | null;
  /** react-native: the file that defines the story (storyFiles() in packages/cli/src), when one is known. */
  storyFile?: string;
  error?: string;
  /** react-native: the story's accessibility results (packages/cli/src/native-a11y), when checked. */
  a11y?: A11yResults;
} & Story;

/** An element a rule found, as the web's axe results have it (A11yNode in packages/cli/src/lib.ts). */
type A11yNode = {
  target: (string | string[])[];
  html: string;
  failureSummary: string;
  /** Where it is on the screenshot, in its pixels. */
  rect?: { x: number; y: number; width: number; height: number };
};

export type A11yRule = {
  id: string;
  impact: string | null;
  help: string;
  helpUrl: string;
  nodes: A11yNode[];
  /** A rule with more elements than `nodes` lists (20): the target of every one (`target[0]`). */
  allTargets?: string[];
};

export type A11yResults = {
  violations: A11yRule[];
  /** Needs review: the checks could not decide. */
  incomplete: A11yRule[];
};

export type A11yTotals = {
  /** Screenshots (a story on a platform, in a theme) with at least one violation. */
  stories: number;
  /** Violating elements. */
  violations: number;
  /** Violating elements the base did not have. */
  new: number;
};

type DiffImages = {
  before?: string;
  after?: string;
  diff?: string;
};

export type DiffStatus = 'changed' | 'added' | 'removed' | 'unchanged';

export type ReportItem = {
  platform: Platform;
  theme: string;
  key: string;
  status: DiffStatus;
  /** react-native: the file that defines the story, as in packages/cli/src/lib.ts. iOS and Android have none. */
  file?: string | null;
  diffPixels?: number;
  ratio?: number;
  sizeChanged?: boolean;
  images?: DiffImages;
  /**
   * What a changed story looks like: a hash of its key and of its head screenshot's bytes (16 hex
   * digits). An approval covers this look only.
   */
  look?: string;
  a11y?: A11yResults & {
    /** Ids of the violated rules with an element (rule + target) that the base did not have. */
    newViolations: string[];
    /** How many violating elements the base did not have. */
    newNodes: number;
  };
} & Story;

/** A story (on a platform, in one theme) whose capture failed on one side or both: it cannot be compared. */
export type CaptureError = {
  platform: Platform;
  key: string;
  theme: string;
  side: 'base' | 'head' | 'both';
  /** Why (the head's reason when both failed). */
  error: string;
} & Story;

export type Report = {
  imageUrls?: Record<string, string>;
  totals: Record<DiffStatus, number>;
  /** Present when any screenshot was checked for accessibility (react-native). */
  a11yTotals?: A11yTotals;
  items: ReportItem[];
  /** Stories that could not be captured, kept out of items and totals (absent when there are none). */
  errors?: CaptureError[];
  minPixels: number;
  threshold: number;
};

type StorybookIndexEntry = {
  type: string;
  id: string;
  title: string;
  name: string;
  /** The story's file, from the folder Metro ran in. */
  importPath?: unknown;
};

export type StorybookIndex = {
  entries: Record<string, StorybookIndexEntry>;
};

/**
 * Story names to skip (case-insensitive substring match), from STORYDIFF_IGNORE_STORY_NAMES.
 * Composite stories like "All Variants" duplicate coverage already in the individual variant stories.
 */
export function ignoredStoryNames(env: NodeJS.ProcessEnv = process.env): string[] {
  return (env.STORYDIFF_IGNORE_STORY_NAMES ?? 'All Variants')
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
}

/**
 * Return the playable (non-docs) stories from a Storybook index — the `/index.json`
 * the React Native Storybook channel server builds from the story files.
 */
export function listStories(
  idx: StorybookIndex,
  ignore: string[] = ignoredStoryNames(),
): (Story & Pick<StorybookIndexEntry, 'importPath'>)[] {
  return Object.values(idx.entries)
    .filter((e) => e.type === 'story')
    .filter((e) => !ignore.some((p) => e.name.toLowerCase().includes(p)))
    .map((e) => ({ id: e.id, title: e.title, name: e.name, importPath: e.importPath }));
}

export function ensureDir(dir: string): void {
  fs.mkdirSync(dir, { recursive: true });
}

/** What a JSON text holds; `what` names it when it is not one. */
export const parseJson = <T>(text: string, what: string) =>
  Effect.try({
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion
    try: () => JSON.parse(text) as T,
    catch: (cause) => new Failure({ message: `${what} is not valid JSON (${messageOf(cause)})`, cause }),
  });

export const readPng = Effect.fnUntraced(function* (file: string) {
  const bytes = yield* (yield* FileSystem).readFile(file);
  return yield* Effect.try({
    try: () => PNG.sync.read(Buffer.from(bytes)),
    catch: (cause) => new Failure({ message: messageOf(cause), cause }),
  });
});

/** Copy `src` into a fresh w×h canvas (top-left aligned), filling the rest with `fill` rgba. */
export function pad(src: PNG, w: number, h: number, fill: [number, number, number, number] = [255, 255, 255, 0]): PNG {
  const out = new PNG({ width: w, height: h });
  for (let i = 0; i < out.data.length; i += 4) {
    out.data[i] = fill[0];
    out.data[i + 1] = fill[1];
    out.data[i + 2] = fill[2];
    out.data[i + 3] = fill[3];
  }
  const rows = Math.min(src.height, h);
  const cols = Math.min(src.width, w);
  for (let y = 0; y < rows; y++) {
    for (let x = 0; x < cols; x++) {
      const si = (src.width * y + x) << 2;
      const di = (w * y + x) << 2;
      out.data[di] = src.data[si];
      out.data[di + 1] = src.data[si + 1];
      out.data[di + 2] = src.data[si + 2];
      out.data[di + 3] = src.data[si + 3];
    }
  }
  return out;
}

/**
 * The options a script was started with. An option it does not know, or one without its value, stops
 * it with `usage`. An empty value (an unset input of the action) stays ''.
 */
export const scriptArgs = <T extends ParseArgsOptionsConfig>(options: T, usage: string) =>
  Effect.try({
    try: () => parseArgs({ options }).values,
    catch: (cause) => new Failure({ message: `${messageOf(cause)}\n${usage}`, cause }),
  });

/**
 * Split a command-line string into arguments the way a POSIX shell would, without expanding
 * anything: whitespace separates, '…' is literal, "…" honors \" \\ \$ \`, and \ escapes outside
 * quotes. `-skipMacroValidation 'OTHER_SWIFT_FLAGS=$(inherited) -D CI'` -> 2 arguments.
 */
export function splitArgs(line: string): string[] {
  const out: string[] = [];
  let cur = '';
  let isInWord = false;
  let quote: "'" | '"' | null = null;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (quote === "'") {
      if (c === "'") quote = null;
      else cur += c;
    } else if (quote === '"') {
      if (c === '"') quote = null;
      else if (c === '\\' && i + 1 < line.length && '"\\$`'.includes(line[i + 1])) cur += line[++i];
      else cur += c;
    } else if (c === "'" || c === '"') {
      quote = c;
      isInWord = true;
    } else if (c === '\\' && i + 1 < line.length) {
      cur += line[++i];
      isInWord = true;
    } else if (/\s/.test(c)) {
      if (isInWord) out.push(cur);
      cur = '';
      isInWord = false;
    } else {
      cur += c;
      isInWord = true;
    }
  }
  if (quote) throw new Error(`Unterminated ${quote} quote in: ${line}`);
  if (isInWord) out.push(cur);
  return out;
}
