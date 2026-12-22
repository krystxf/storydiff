// Put the review data (review-data.ts) into an HTML report that is already built, in place of what
// its <script type="application/json" id="review-data"> holds. Nothing else in the file changes.
//
//   node review-slot.ts --report <file.html> --data <review-data.json>
//
// Part of the approval path: nothing from npm.

import fs from 'node:fs';
import { parseArgs } from 'node:util';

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

/** JSON that is safe inside a <script>: no text in it can end the element or open a comment. */
const inlineJson = (value: unknown): string =>
  JSON.stringify(value).replace(/[<>\u2028\u2029]/g, (char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, '0')}`);

const { values } = parseArgs({ options: { report: { type: 'string' }, data: { type: 'string' } } });
if (!values.report || !values.data) throw new Error('usage: review-slot.ts --report <file.html> --data <review-data.json>');
const data: unknown = JSON.parse(fs.readFileSync(values.data, 'utf8'));
fs.writeFileSync(values.report, fill(fs.readFileSync(values.report), inlineJson(data)));
