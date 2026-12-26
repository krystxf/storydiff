// Checks report.json before evaluate.ts decides anything from it: the report can come from another
// version of storydiff, and a status that evaluate.ts does not know would count as "no change".
// What decides is checked here. Every other field is kept and stays `unknown`, so that whoever
// reads one has to check it first.
//
// packages/cli/src and packages/native-core/scripts have the same file, because each action runs
// with one of the packages only. A test fails when they differ. It imports only types.

import type { CaptureError, DiffStatus } from './lib.ts';

type Images = { before?: string; after?: string; diff?: string };
type Names = { title: string; name: string; theme: string; [field: string]: unknown };
/** A story of the report. */
export type CheckedItem = Names & {
  key: string;
  status: DiffStatus;
  images?: Images;
  /**
   * The file that defines it (isRepositoryPath()), as the pull request's run found it. null: the run looked
   * for it and does not know it, and a pull request can bring that about. Absent: the capture looks for none
   * (iOS, Android, older versions). Neither says that nobody owns the story.
   */
  file?: string | null;
};
/** A story that could not be captured. */
export type CheckedError = Names & { side: CaptureError['side']; error: string };
export type CheckedReport = {
  totals: Record<DiffStatus, number>;
  items: CheckedItem[];
  errors?: CheckedError[];
  [field: string]: unknown;
};

/** The images evaluate.ts shows for each status. The type makes the keys exactly the known statuses. */
const IMAGES: Record<DiffStatus, (keyof Images)[]> = {
  changed: ['before', 'after', 'diff'],
  added: ['after'],
  removed: ['before'],
  unchanged: [],
};
const isStatus = (value: string): value is DiffStatus => Object.hasOwn(IMAGES, value);
const STATUSES = Object.keys(IMAGES).filter(isStatus);

export const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** Linux takes no longer path. */
const MAX_PATH = 4096;
/**
 * Whether a path has the one form that CODEOWNERS patterns are matched against: from the repository's
 * root, as git lists it (`apps/web/src/Button.stories.tsx`). Says nothing about whether it exists.
 */
export const isRepositoryPath = (value: string): boolean =>
  value.length <= MAX_PATH && !/[\\\p{Cc}]/u.test(value) && !value.split('/').some((name) => ['', '.', '..'].includes(name));

/** Text of a report for the log, where a line that starts with ::, or ##[ anywhere, is a command to GitHub. */
export const quoted = (value: unknown): string => JSON.stringify(value).replaceAll('##[', String.raw`##\u005b`);

function wrong(field: string, value: unknown, expected: string): never {
  // toWellFormed(): the cut can leave half an emoji.
  const found = value === undefined ? 'missing' : quoted(value).slice(0, 40).toWellFormed();
  throw new Error(`report.json: ${field} is ${found}, expected ${expected}`);
}

const object = (field: string, value: unknown): Record<string, unknown> => (isRecord(value) ? value : wrong(field, value, 'an object'));
const list = (field: string, value: unknown): unknown[] => (Array.isArray(value) ? value : wrong(field, value, 'a list'));
const text = (field: string, value: unknown): string => (typeof value === 'string' ? value : wrong(field, value, 'a string'));
const oneOf = <T extends string>(field: string, value: unknown, known: T[]): T =>
  known.find((k) => k === value) ?? wrong(field, value, `one of ${known.join(', ')}`);

function repositoryPath(field: string, value: unknown): string {
  const path = text(field, value);
  return isRepositoryPath(path) ? path : wrong(field, value, "a path from the repository's root");
}

const checkNames = (field: string, value: Record<string, unknown>): Names => ({
  ...value,
  title: text(`${field}.title`, value.title),
  name: text(`${field}.name`, value.name),
  theme: text(`${field}.theme`, value.theme),
});

function checkImages(field: string, value: unknown, needed: (keyof Images)[]): { images?: Images } {
  if (value === undefined && !needed.length) return {};
  const images = object(field, value);
  const checked: Images = {};
  for (const name of IMAGES.changed) {
    if (needed.includes(name) || images[name] !== undefined) checked[name] = text(`${field}.${name}`, images[name]);
  }
  return { images: { ...images, ...checked } };
}

function checkItem(field: string, value: unknown): CheckedItem {
  const item = object(field, value);
  const status = oneOf(`${field}.status`, item.status, STATUSES);
  return {
    ...item,
    ...checkNames(field, item),
    key: text(`${field}.key`, item.key),
    status,
    ...checkImages(`${field}.images`, item.images, IMAGES[status]),
    ...(item.file != null && { file: repositoryPath(`${field}.file`, item.file) }),
  };
}

function checkError(field: string, value: unknown): CheckedError {
  const error = object(field, value);
  return {
    ...checkNames(field, error),
    side: oneOf(`${field}.side`, error.side, ['base', 'head', 'both']),
    error: text(`${field}.error`, error.error),
  };
}

function parseJson(json: string): unknown {
  try {
    return JSON.parse(json);
  } catch {
    throw new Error('report.json: not valid JSON');
  }
}

/** The report in the text of a report.json, with every field it has. Throws on one that evaluate.ts cannot read. */
export function parseReport(json: string): CheckedReport {
  const report = object('the report', parseJson(json));
  const totals = object('totals', report.totals);
  const items = list('items', report.items).map((item, i) => checkItem(`items[${i}]`, item));
  const errors =
    report.errors === undefined ? {} : { errors: list('errors', report.errors).map((error, i) => checkError(`errors[${i}]`, error)) };

  // Approvals are kept by key: with one key, a story would share the approval of another.
  const keys = new Set<string>();
  for (const [i, { key }] of items.entries()) {
    if (keys.has(key)) wrong(`items[${i}].key`, key, 'a key that no other item has');
    keys.add(key);
  }

  const counts: CheckedReport['totals'] = { changed: 0, added: 0, removed: 0, unchanged: 0 };
  for (const item of items) counts[item.status]++;
  for (const status of STATUSES) {
    if (totals[status] !== counts[status]) wrong(`totals.${status}`, totals[status], `${counts[status]}, the number of such items`);
  }

  return { ...report, totals: { ...totals, ...counts }, items, ...errors };
}
