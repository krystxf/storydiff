// Checks report.json before evaluate.ts decides anything from it: the report can come from another
// version of storydiff, and a status that evaluate.ts does not know would count as "no change".
// Only what evaluate.ts reads is checked, and fields it does not know are kept.
//
// packages/cli/src and packages/native-core/scripts have the same file, because each action runs
// with one of the packages only. A test fails when they differ. It runs on the approval path,
// before any npm install: nothing from npm, and only types from lib.ts.

import type { DiffStatus, Report } from './lib.ts';

/** The images evaluate.ts shows for each status. The type makes the keys exactly the known statuses. */
const IMAGES: Record<DiffStatus, string[]> = {
  changed: ['before', 'after', 'diff'],
  added: ['after'],
  removed: ['before'],
  unchanged: [],
};

function wrong(field: string, value: unknown, expected: string): never {
  const found = value === undefined ? 'missing' : JSON.stringify(value).slice(0, 40);
  throw new Error(`report.json: ${field} is ${found}, expected ${expected}`);
}

function object(field: string, value: unknown): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) wrong(field, value, 'an object');
  return value as Record<string, unknown>;
}

function list(field: string, value: unknown): unknown[] {
  return Array.isArray(value) ? value : wrong(field, value, 'a list');
}

function strings(field: string, value: Record<string, unknown>, names: string[]): void {
  for (const name of names) if (typeof value[name] !== 'string') wrong(`${field}.${name}`, value[name], 'a string');
}

function oneOf(field: string, value: unknown, known: string[]): void {
  if (typeof value !== 'string' || !known.includes(value)) wrong(field, value, `one of ${known.join(', ')}`);
}

function checkItem(field: string, value: unknown): void {
  const item = object(field, value);
  oneOf(`${field}.status`, item.status, Object.keys(IMAGES));
  strings(field, item, ['key', 'title', 'name', 'theme']);
  const images = IMAGES[item.status as DiffStatus];
  if (images.length) strings(`${field}.images`, object(`${field}.images`, item.images), images);
}

function checkError(field: string, value: unknown): void {
  const error = object(field, value);
  strings(field, error, ['title', 'name', 'theme', 'error']);
  oneOf(`${field}.side`, error.side, ['base', 'head', 'both']);
}

/** The report in the text of a report.json, as it is there. Throws on one that evaluate.ts cannot read. */
export function parseReport(json: string): Report {
  let value: unknown;
  try {
    value = JSON.parse(json);
  } catch {
    throw new Error('report.json: not valid JSON');
  }
  const report = object('the report', value);
  object('totals', report.totals);
  list('items', report.items).forEach((item, i) => checkItem(`items[${i}]`, item));
  if (report.errors !== undefined) list('errors', report.errors).forEach((error, i) => checkError(`errors[${i}]`, error));
  return value as Report;
}
