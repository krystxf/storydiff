/* oxlint-disable typescript/no-unsafe-type-assertion */
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { pipeline } from 'node:stream';
import { parseArgs, type ParseArgsOptionsConfig } from 'node:util';

import * as Effect from 'effect/Effect';
import { PNG } from 'pngjs';

import { attempt, Failure } from './runtime.ts';

export type Story = {
  id: string;
  title: string;
  name: string;
};

export type ManifestEntry = {
  theme: string;
  /** The screenshot. */
  file: string | null;
  /** The file that defines the story (storyFiles()), when one is known. */
  storyFile?: string;
  /** The static snapshot of the rendered story (<basename>.snapshot.json), when one was saved. */
  snapshot?: string;
  /** What axe-core found in the story (absent when it was not checked or axe failed). */
  a11y?: A11yResults;
  error?: string;
  /** Set when the story was captured before it had loaded: what it waited for. */
  unsettled?: string;
} & Story;

export type A11yNode = {
  /** axe's selector path: one entry per frame, an array for an element inside a shadow root. A React
   *  Native story's: one entry, the element's path from the story root with its text or name. */
  target: (string | string[])[];
  html: string;
  failureSummary: string;
  /** Where the element is on the screenshot, in its pixels: React Native results only (there is no
   *  DOM snapshot to find the element in, so the report outlines this rectangle). */
  rect?: { x: number; y: number; width: number; height: number };
};

export type A11yRule = {
  id: string;
  impact: string | null;
  help: string;
  helpUrl: string;
  nodes: A11yNode[];
  /** A React Native rule with more elements than `nodes` lists (20): the target of every one (`target[0]`). */
  allTargets?: string[];
};

/** The target of every element that a rule found: `nodes` holds the first 20 only, and allTargets all of them when there are more. */
export const elementTargets = (rule: A11yRule): A11yNode['target'][] => rule.allTargets?.map((t) => [t]) ?? rule.nodes.map((n) => n.target);

export type A11yResults = {
  violations: A11yRule[];
  /** "Needs review": axe could not decide. */
  incomplete: A11yRule[];
};

/** What capture.ts saves for the report's "Rendered" view. */
export type Snapshot = {
  html: string;
  /** One CSS text block per stylesheet, in document order, with fonts and images inlined. */
  css: string[];
  htmlAttrs: Record<string, string>;
  bodyAttrs: Record<string, string>;
  /** CSS pixels (the PNG is 2x). */
  w: number;
  h: number;
};

export type DiffSnapshots = {
  before?: string;
  after?: string;
};

export type DiffImages = {
  before?: string;
  after?: string;
  diff?: string;
};

export type DiffStatus = 'changed' | 'added' | 'removed' | 'unchanged';

export type ReportItem = {
  theme: string;
  key: string;
  status: DiffStatus;
  /**
   * The file that defines the story, from the repository's root: `apps/web/src/Button.stories.tsx`. The
   * base's, for a story that the base has: the head's index cannot change it. The workflow of the pull
   * request and the code it runs can, as they can change all of this report. null when it is not known; reports of older versions have none.
   */
  file?: string | null;
  diffPixels?: number;
  ratio?: number;
  sizeChanged?: boolean;
  images?: DiffImages;
  snapshots?: DiffSnapshots;
  /** From the head capture (the base one for a removed story). */
  a11y?: A11yResults & {
    /** Ids of the violated rules with an element (rule + selector) that the base did not have. */
    newViolations: string[];
    /** How many violating elements the base did not have (a rule can be old with a new element). */
    newNodes: number;
  };
} & Story;

/** The accessibility issues of a report as `--json` lists them: one per rule of a story and theme, with every element. */
export const a11yIssues = (items: readonly ReportItem[]) =>
  items.flatMap((i) =>
    (i.a11y?.violations ?? []).map((r) => ({
      key: i.key,
      title: i.title,
      name: i.name,
      theme: i.theme,
      rule: r.id,
      impact: r.impact,
      help: r.help,
      helpUrl: r.helpUrl,
      isNew: i.a11y!.newViolations.includes(r.id),
      targets: elementTargets(r).map((target) => target.map((t) => (Array.isArray(t) ? t.join(' ') : t)).join(' >> ')),
    })),
  );

export type A11yTotals = {
  /** Stories (a story and theme each) with at least one violation. */
  stories: number;
  /** Violating elements in all. */
  violations: number;
  /** Violating elements that the base did not have. */
  new: number;
};

/** The device a React Native run captured on. */
export type CaptureDevice = {
  name: string;
  /** "iOS 26.5", "Android 16" */
  os: string;
  /** A simulator's UDID, an Android emulator's adb serial. */
  udid: string;
  /** Screenshot pixels per point. */
  scale: number;
};

/** A story (in one theme) whose capture failed on one side or both: it cannot be compared. */
export type CaptureError = {
  key: string;
  id: string;
  title: string;
  name: string;
  theme: string;
  side: 'base' | 'head' | 'both';
  /** Why (the head's reason when both failed). */
  error: string;
};

export type Report = {
  /** What was captured: a web Storybook in Chromium (also when absent) or React Native stories on a device. */
  platform?: 'web' | 'react-native';
  device?: CaptureDevice;
  imageUrls?: Record<string, string>;
  /** Workflow artifact URL of the standalone HTML report, when it was uploaded. */
  htmlReportUrl?: string;
  totals: Record<DiffStatus, number>;
  a11yTotals?: A11yTotals;
  /** Why the stories have no accessibility results (a React Native run that could not check them). */
  a11yNote?: string;
  items: ReportItem[];
  /** Stories that could not be captured, kept out of items and totals (absent when there are none). */
  errors?: CaptureError[];
  minPixels: number;
  threshold: number;
};

/** What a JSON file holds. */
export const readJson = <T>(file: string) => attempt(() => JSON.parse(fs.readFileSync(file, 'utf8')) as T);

type StorybookIndexEntry = {
  type: string;
  id: string;
  title: string;
  name: string;
  /** The story's file, from the folder Storybook ran in. */
  importPath?: unknown;
};

// Story names to skip (case-insensitive substring match). Composite stories like
// "All Variants" duplicate coverage already in the individual variant stories.
const IGNORE_STORY_NAMES = process.env.STORYDIFF_IGNORE_STORY_NAMES ?? 'All Variants';

/** Read Storybook's built index.json and return the playable (non-docs) stories, without those whose name is in `ignored`. */
export const listStories = Effect.fnUntraced(function* (staticDir: string, ignored: string = IGNORE_STORY_NAMES) {
  const names = ignored
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  const idx = yield* readJson<{ entries: Record<string, StorybookIndexEntry> }>(path.join(staticDir, 'index.json'));
  return yield* attempt(() =>
    Object.values(idx.entries)
      .filter((e) => e.type === 'story')
      .filter((e) => !names.some((p) => e.name.toLowerCase().includes(p)))
      .map((e) => ({ id: e.id, title: e.title, name: e.name, importPath: e.importPath })),
  );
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
 * The smallest number of differing pixels that counts as a change. Empty or unset (an action input
 * left blank) is the default; anything else must be a whole number, 0 or more. Throws otherwise:
 * NaN would make every story "unchanged".
 */
export function minDiffPixelsOf(raw: string | undefined, name = 'min-diff-pixels', fallback = 20): number {
  const value = (raw ?? '').trim();
  if (!value) return fallback;
  if (!/^\d+$/.test(value)) throw new Error(`${name} must be a whole number of pixels, 0 or more (got ${JSON.stringify(raw)})`);
  return Number(value);
}

/** pixelmatch's per-pixel color threshold, from 0 to 1. Empty or unset is the default; throws for anything else. */
export function thresholdOf(raw: string | undefined, name = 'pixelmatch-threshold', fallback = 0.1): number {
  const value = (raw ?? '').trim();
  if (!value) return fallback;
  const n = /^(\d+(\.\d*)?|\.\d+)$/.test(value) ? Number(value) : NaN;
  if (!(n >= 0 && n <= 1)) throw new Error(`${name} must be a number from 0 to 1 (got ${JSON.stringify(raw)})`);
  return n;
}

/**
 * Why a comma-separated list of themes cannot be used, or null. A theme name goes into file names
 * and report keys as it is, and the report groups a story's themes by that key: letters, digits,
 * `-` and `_` only.
 */
export function themesProblem(list: string): string | null {
  const themes = list
    .split(',')
    .map((t) => t.trim())
    .filter(Boolean);
  if (!themes.length) return 'themes needs at least one theme name';
  const bad = themes.find((t) => !/^[A-Za-z0-9_-]+$/.test(t));
  if (bad === undefined) return null;
  const close = bad.replace(/[^A-Za-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '');
  return (
    `theme ${JSON.stringify(bad)} cannot be used: a theme name has letters, digits, - and _ only${close && ` (for example ${close})`}, ` +
    'and is one that the `theme` global of your .storybook/preview knows'
  );
}

/** Directories named node_modules in the repo, outside other node_modules, relative to `root`. */
export function findNodeModules(root: string, rel = '', depth = 0): string[] {
  const found: string[] = [];
  for (const e of fs.readdirSync(path.join(root, rel), { withFileTypes: true })) {
    if (!e.isDirectory() && !e.isSymbolicLink()) continue;
    const p = path.join(rel, e.name);
    if (e.name === 'node_modules') found.push(p);
    else if (e.isDirectory() && !e.name.startsWith('.') && depth < 4) found.push(...findNodeModules(root, p, depth + 1));
  }
  return found;
}

/** A link to a folder or a file; on Windows a junction for a folder, and a copy of a file where a file link is not allowed. */
function link(target: string, at: string): void {
  let isDir = false;
  try {
    isDir = fs.statSync(target).isDirectory();
  } catch {
    // a dangling link stays one
  }
  try {
    fs.symlinkSync(target, at, isDir ? 'junction' : 'file');
  } catch (e) {
    if (isDir || process.platform !== 'win32') throw e;
    fs.copyFileSync(target, at);
  }
}

export type LinkedDependencies = {
  /** Workspace packages (repository paths) that the base checkout's node_modules link to in the checkout. */
  workspace: string[];
  /** Workspace packages linked in the working tree that the base commit does not have. */
  missing: string[];
  /** Workspace packages whose entry point (main or module) is in the working tree but not in the
   *  checkout: built files, which the base build will not find. */
  unbuilt: { dir: string; entry: string }[];
};

/**
 * Give `tree` (a checkout of another commit of the repository at `repo`) the dependencies
 * installed in `repo`, without installing anything. Linking each node_modules folder as a whole
 * would also link the workspace packages in it (node_modules/@acme/ui -> ../../packages/ui) to the
 * working tree's sources, and the base would be built from them. So each node_modules folder of
 * the repository becomes a folder of links to the entries of the installed one (scopes and .bin
 * one level down), and an entry whose real path is a workspace package (in the repository, outside
 * every node_modules) links to that package in `tree` instead. Only links to the installed
 * packages are made: thousands of entries take well under a second. Works for npm, yarn
 * (node_modules) and pnpm workspaces, whose node_modules/.pnpm store is linked as it is.
 */
export const linkDependencies = (repo: string, tree: string) => attempt(() => linkInstalled(repo, tree));

function linkInstalled(repo: string, tree: string): LinkedDependencies {
  const repoReal = fs.realpathSync(repo);
  const result: LinkedDependencies = { workspace: [], missing: [], unbuilt: [] };
  /** The repository path of a workspace package, for the real path of an installed entry; null for anything else. */
  const workspacePackage = (real: string): string | null => {
    const rel = path.relative(repoReal, real);
    if (!rel || rel.startsWith('..') || path.isAbsolute(rel) || rel.split(path.sep).includes('node_modules')) return null;
    return rel;
  };
  const linkEntry = (from: string, to: string, entry: fs.Dirent): void => {
    const source = path.join(from, entry.name);
    const at = path.join(to, entry.name);
    if (entry.isSymbolicLink()) {
      let real: string | null = null;
      try {
        real = fs.realpathSync(source);
      } catch {
        // dangling: linked as it is below
      }
      const pkg = real && workspacePackage(real);
      if (pkg) {
        const inTree = path.join(tree, pkg);
        if (fs.existsSync(inTree)) {
          link(inTree, at);
          if (!fs.statSync(real!).isDirectory()) return; // a bin of the package (npm links them)
          if (!result.workspace.includes(pkg)) result.workspace.push(pkg);
          for (const field of ['main', 'module']) {
            const entryFile = readPackageField(path.join(real!, 'package.json'), field);
            if (
              entryFile &&
              fs.existsSync(path.join(real!, entryFile)) &&
              !fs.existsSync(path.join(inTree, entryFile)) &&
              !result.unbuilt.some((u) => u.dir === pkg)
            ) {
              result.unbuilt.push({ dir: pkg, entry: entryFile });
            }
          }
        } else if (fs.statSync(real!).isDirectory() && !result.missing.includes(pkg)) result.missing.push(pkg);
        return;
      }
    } else if (path.basename(from) === '.bin' && entry.isFile()) {
      // pnpm's bin scripts find their package relative to where they are: from a copy, a
      // workspace package's bin runs the checkout's (and any other runs the installed one).
      fs.copyFileSync(source, at);
      return;
    }
    link(source, at);
  };
  for (const nm of findNodeModules(repo)) {
    const from = path.join(repo, nm);
    const to = path.join(tree, nm);
    // A folder the base commit does not have, or a node_modules it has itself.
    if (!fs.existsSync(path.dirname(to)) || fs.lstatSync(to, { throwIfNoEntry: false })) continue;
    fs.mkdirSync(to);
    for (const entry of fs.readdirSync(from, { withFileTypes: true })) {
      if (entry.isDirectory() && (entry.name.startsWith('@') || entry.name === '.bin')) {
        fs.mkdirSync(path.join(to, entry.name));
        for (const inner of fs.readdirSync(path.join(from, entry.name), { withFileTypes: true })) {
          linkEntry(path.join(from, entry.name), path.join(to, entry.name), inner);
        }
      } else linkEntry(from, to, entry);
    }
  }
  return result;
}

function readPackageField(file: string, field: string): string | null {
  try {
    const value = (JSON.parse(fs.readFileSync(file, 'utf8')) as Record<string, unknown>)[field];
    return typeof value === 'string' ? value : null;
  } catch {
    return null;
  }
}

/** Filesystem/URL-safe slug. */
export function safe(s: string): string {
  return String(s).replace(/[^a-zA-Z0-9._-]/g, '-');
}

/**
 * A story id as file names and report keys carry it. safe() alone maps every other character to
 * `-`, so `ボタン--primary` and `カード--primary` would both be `-----primary` and overwrite each
 * other: an id that safe() changes gets a short hash of itself. Ids that are safe already (what
 * Storybook makes of ASCII titles) stay as they are, so their caches and approvals stay valid. A long
 * one is cut, with the same hash: a file name has 255 bytes at most, and the theme and
 * `.snapshot.json` come after it.
 */
export function safeId(id: string): string {
  const slug = safe(id);
  const short = slug.length > 200 ? slug.slice(0, 180) : slug;
  return short === id ? id : `${short}_${crypto.createHash('sha256').update(id).digest('hex').slice(0, 8)}`;
}

/** The report key of a story in one theme: `<safeId>__<theme>` (the report groups themes by that suffix). */
export const storyKey = (id: string, theme: string): string => `${safeId(id)}__${safe(theme)}`;

/**
 * The options a script was started with. An option it does not know, or one without its value, stops
 * it with `usage`. An empty value (an unset input of the action) stays ''.
 */
export const scriptArgs = <T extends ParseArgsOptionsConfig>(options: T, usage: string) =>
  Effect.mapError(
    attempt(() => parseArgs({ options }).values),
    ({ message, cause }) => new Failure({ message: `${message}\n${usage}`, cause }),
  );

const MIME: Record<string, string> = {
  '.html': 'text/html',
  '.js': 'text/javascript',
  '.mjs': 'text/javascript',
  '.css': 'text/css',
  '.json': 'application/json',
  '.map': 'application/json',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.webp': 'image/webp',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.txt': 'text/plain',
};

/**
 * Serve a built Storybook on 127.0.0.1, at the root (its files use absolute URLs too), until the scope
 * closes. Gives the port, a free one.
 */
export const serveStatic = Effect.fnUntraced(function* (root: string) {
  // The real path, so that a symlink inside the build cannot lead out of it.
  const resolvedRoot = yield* attempt(() => fs.realpathSync(path.resolve(root)));
  // root + separator: a bare prefix would also let in a sibling such as storybook-static-old.
  const inside = (f: string): boolean =>
    f === resolvedRoot || f.startsWith(resolvedRoot.endsWith(path.sep) ? resolvedRoot : resolvedRoot + path.sep);
  const server = http.createServer((req, res) => {
    try {
      let p = decodeURIComponent((req.url ?? '/').split('?')[0]);
      if (p === '/' || p === '') p = '/index.html';
      const file = path.join(resolvedRoot, p);
      const real = fs.existsSync(file) ? fs.realpathSync(file) : file;
      if (!inside(file) || !inside(real)) {
        res.writeHead(403);
        res.end();
        return;
      }
      if (!fs.existsSync(file) || fs.statSync(file).isDirectory()) {
        res.writeHead(404);
        res.end('not found');
        return;
      }
      fs.accessSync(file, fs.constants.R_OK);
      res.writeHead(200, { 'content-type': MIME[path.extname(file)] || 'application/octet-stream' });
      // Not pipe(), which leaves the file open when the page stops the request, and throws what goes wrong with it.
      pipeline(fs.createReadStream(file), res, () => {});
    } catch (e) {
      res.writeHead(500);
      res.end(String(e));
    }
  });
  yield* Effect.acquireRelease(
    Effect.callback<void, Failure>((resume) => {
      server.once('error', (cause) => resume(Effect.fail(new Failure({ message: cause.message, cause }))));
      server.listen(0, '127.0.0.1', () => resume(Effect.void));
    }),
    () =>
      Effect.sync(() => {
        server.close();
        server.closeAllConnections();
      }),
  );
  return (server.address() as AddressInfo).port;
});
