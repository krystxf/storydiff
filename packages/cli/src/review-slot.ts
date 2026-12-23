// Put the review data (review-data.ts) into an HTML report that is already built, in place of what
// its <script type="application/json" id="review-data"> holds. Nothing else in the file changes.
//
//   node review-slot.ts --report <file.html> --data <review-data.json>
//
// Part of the approval path: from npm only effect.

import { parseArgs } from 'node:util';

import * as Effect from 'effect/Effect';
import { FileSystem } from 'effect/FileSystem';

import { attempt, Failure, runMain } from './runtime.ts';

const OPEN = '<script type="application/json" id="review-data">';
const CLOSE = '</script>';

/**
 * The report with `json` in its element. Bytes, not text: a report can be larger than the longest
 * string. The report's own data has every "<" escaped (report-page.ts), and so has what is written
 * here, so OPEN is only ever the element itself, and the first CLOSE after it is its end.
 */
function fill(report: Buffer, json: string): Buffer {
  const at = report.indexOf(OPEN);
  if (at < 0) throw new Error('the report has no place for review data: an older version of storydiff built it');
  const start = at + OPEN.length;
  if (report.includes(OPEN, start)) throw new Error('the report has more than one place for review data');
  const end = report.indexOf(CLOSE, start);
  if (end < 0) throw new Error('the report is cut short: its review data does not end');
  return Buffer.concat([report.subarray(0, start), Buffer.from(json), report.subarray(end)]);
}

/** JSON made safe inside a <script>: without "<", no text in it can end the element or open a comment. */
const escaped = (json: string): string => json.replace(/</g, '\\u003c');

/**
 * The most the review data may add to a report. Anyone can comment on a public repository, and every
 * review stores another copy of the report. 50 comments about 20 stories each are 0.4 MB.
 */
const MAX_BYTES = 2_000_000;

/** The JSON, escaped, or undefined when it is too much for a report. */
function fitting(json: string): string | undefined {
  // The length before anything is escaped, which only makes it longer: the escaped text can be too long for a string.
  if (json.length > MAX_BYTES) return undefined;
  const text = escaped(json);
  return Buffer.byteLength(text) <= MAX_BYTES ? text : undefined;
}

const isCounting = (feedback: unknown): boolean =>
  typeof feedback === 'object' && feedback !== null && 'isCounting' in feedback && feedback.isCounting === true;

/** The data as JSON, of its comments (ReportDecision) only the feedback that `isKept`. What was decided about each story stays. */
const jsonWith = (data: unknown, isKept: (feedback: unknown) => boolean): string =>
  JSON.stringify(data, (key, value: unknown): unknown => {
    if (key === 'feedback' && Array.isArray(value)) return value.filter(isKept);
    if (key === 'unreadable') return [];
    return key === 'hasAllComments' ? false : value;
  });

function dataFor(data: unknown): string {
  const all = fitting(JSON.stringify(data));
  if (all !== undefined) return all;
  // What counts for nothing goes first: anyone can write it, and it must not hide why a story was rejected.
  const counting = fitting(jsonWith(data, isCounting));
  const shown = counting === undefined ? 'what was decided' : 'the comments that count';
  console.log(`::warning title=Storydiff::The review comments are more than ${MAX_BYTES / 1e6} MB, so the report shows only ${shown}.`);
  return counting ?? escaped(jsonWith(data, () => false));
}

const main = Effect.gen(function* () {
  const fs = yield* FileSystem;
  const { values } = yield* attempt(() => parseArgs({ options: { report: { type: 'string' }, data: { type: 'string' } } }));
  const { report, data } = values;
  if (!report || !data) return yield* new Failure({ message: 'usage: review-slot.ts --report <file.html> --data <review-data.json>' });
  const [html, json] = [yield* fs.readFile(report), yield* fs.readFileString(data)];
  const filled = yield* attempt(() => fill(Buffer.from(html.buffer, html.byteOffset, html.byteLength), dataFor(JSON.parse(json))));
  // Renamed into place, so that a full disk or a stopped job never leaves half a report.
  const whole = `${report}.tmp`;
  yield* fs.writeFile(whole, filled);
  yield* fs.rename(whole, report);
});

runMain(main);
