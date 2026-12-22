import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { parseReport } from '../scripts/report-check.ts';
import { BROKEN_REPORTS, GOOD_REPORTS } from './reports.ts';

describe('parseReport', () => {
  for (const { name, json } of GOOD_REPORTS) {
    it(`returns the report as it is: ${name}`, () => assert.deepEqual(parseReport(json), JSON.parse(json)));
  }
  for (const { name, json, message } of BROKEN_REPORTS) {
    it(`names what is wrong: ${name}`, () => assert.throws(() => parseReport(json), { message: `report.json: ${message}` }));
  }
});
