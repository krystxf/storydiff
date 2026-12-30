import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs, type ParseArgsOptionsConfig } from 'node:util';

import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';
import { PNG } from 'pngjs';

import { manifestSchema, type A11yNode, type A11yRule, type ReportItem } from './report.ts';
import { attempt, Failure } from './runtime.ts';

/** The target of every element that a rule found: `nodes` holds the first 20 only, and allTargets all of them when there are more. */
export const elementTargets = (rule: A11yRule): A11yNode['target'][] =>
  rule.allTargets?.map((t) => (typeof t === 'string' ? [t] : t)) ?? rule.nodes.map((n) => n.target);

/** The accessibility issues of a report as `--json` lists them: one per rule of a story and theme, with every element. */
export const a11yIssues = (items: readonly ReportItem[]) =>
  items.flatMap(({ a11y, ...i }) => {
    if (!a11y) return [];
    return a11y.violations.map((r) => ({
      key: i.key,
      title: i.title,
      name: i.name,
      theme: i.theme,
      device: i.device,
      rule: r.id,
      impact: r.impact,
      help: r.help,
      helpUrl: r.helpUrl,
      isNew: a11y.newViolations.includes(r.id),
      targets: elementTargets(r).map((target) => target.map((t) => (typeof t === 'string' ? t : t.join(' '))).join(' >> ')),
    }));
  });

/** What the text of a JSON file or of a command's answer holds. Fails, with the name of its `source`, when that does not fit the schema. */
export const decodeJson = <S extends Schema.ConstraintDecoder<unknown>>(source: string, text: string, schema: S) =>
  Effect.mapError(
    attempt(() => Schema.decodeSync(Schema.fromJsonString(schema))(text)),
    ({ message, cause }) => new Failure({ message: `${source}: ${message}`, cause }),
  );

/** What a JSON file holds. */
export const readJson = <S extends Schema.ConstraintDecoder<unknown>>(file: string, schema: S) =>
  Effect.flatMap(
    attempt(() => fs.readFileSync(file, 'utf8')),
    (text) => decodeJson(file, text, schema),
  );

/** What the capture into `dir` says of each story. */
export const readManifest = (dir: string) => readJson(path.join(dir, 'manifest.json'), manifestSchema);

/** The version of a package, from its package.json. */
export const readVersion = (file: string) =>
  Effect.map(readJson(file, Schema.Struct({ version: Schema.String })), ({ version }) => version);

export const storybookIndexSchema = Schema.Struct({
  entries: Schema.Record(
    Schema.String,
    Schema.Struct({
      type: Schema.String,
      id: Schema.String,
      title: Schema.String,
      name: Schema.String,
      /** The story's file, from the folder Storybook ran in. */
      importPath: Schema.optionalKey(Schema.Unknown),
    }),
  ),
});
export type StorybookIndex = typeof storybookIndexSchema.Type;

// Story names to skip: each is looked for in any case, from the start of the name or after a space, so that
// "All Variants" does not skip "Small Variants". (A story with all variants repeats what the others show.)
export const IGNORE_STORY_NAMES = process.env.STORYDIFF_IGNORE_STORY_NAMES ?? 'All Variants';

/** The playable (non-docs) stories of a Storybook, without those whose name is in `ignored`. */
export function storiesOf({ entries }: StorybookIndex, ignored: string = IGNORE_STORY_NAMES) {
  const names = ignored
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  return Object.values(entries)
    .filter((e) => e.type === 'story')
    .filter((e) => !names.some((p) => ` ${e.name.toLowerCase()}`.includes(` ${p}`)))
    .map((e) => ({ id: e.id, title: e.title, name: e.name, importPath: e.importPath }));
}

/** The stories of a built Storybook, from its index.json. */
export const listStories = (staticDir: string, ignored?: string) =>
  Effect.map(readJson(path.join(staticDir, 'index.json'), storybookIndexSchema), (index) => storiesOf(index, ignored));

/** The last chunk of every PNG: a file that was cut short does not end with it. */
const PNG_END = Buffer.from('0000000049454e44ae426082', 'hex');

export const isWholePng = (bytes: Buffer): boolean => bytes.subarray(-PNG_END.length).equals(PNG_END);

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
    const from = src.width * y * 4;
    out.data.set(src.data.subarray(from, from + cols * 4), w * y * 4);
  }
  return out;
}

/**
 * The smallest number of differing pixels that counts as a change. Empty or unset is 20; anything
 * else must be a whole number, 0 or more. Throws otherwise: NaN would make every story "unchanged".
 */
export function minDiffPixelsOf(raw: string | undefined, name: string): number {
  const value = (raw ?? '').trim();
  if (!value) return 20;
  if (!/^\d+$/.test(value)) throw new Error(`${name} must be a whole number of pixels, 0 or more (got ${JSON.stringify(raw)})`);
  return Number(value);
}

/**
 * pixelmatch's per-pixel color threshold, from 0 to 1. Throws for anything else. Empty or unset is 0.03:
 * both sides come from one machine and one browser, so unchanged stories match exactly, and a low
 * tolerance is safe. At pixelmatch's own 0.1 a box that goes from white to #e5e5e5, or an outline button
 * that loses its round corners, is unchanged.
 */
export function thresholdOf(raw: string | undefined, name: string): number {
  const value = (raw ?? '').trim();
  if (!value) return 0.03;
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

/** The report key of a story in one theme: `<safeId>__<theme>`, or `<safeId>__<device>__<theme>` for one captured on a device. */
export const storyKey = (id: string, theme: string, device?: string): string =>
  [safeId(id), ...(device ? [safe(device)] : []), safe(theme)].join('__');

/**
 * The options a script was started with. An option it does not know, or one without its value, stops
 * it with `usage`. An empty value (an unset input of the action) stays ''.
 */
export const scriptArgs = <T extends ParseArgsOptionsConfig>(options: T, usage: string) =>
  Effect.mapError(
    attempt(() => parseArgs({ options }).values),
    ({ message, cause }) => new Failure({ message: `${message}\n${usage}`, cause }),
  );
