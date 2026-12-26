import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { BROKEN_REPORTS, GOOD_REPORTS } from '../../cli/__tests__/reports.ts';
import { isRepositoryPath, parseReport } from '../scripts/report-check.ts';

describe('isRepositoryPath', () => {
  it('takes any name that git can list, up to the longest path there is', () => {
    for (const path of ['a', '.storybook/a.tsx', 'a/..b/...', 'a b/[c]/ボタン.tsx', 'C:/a', `a/${'b'.repeat(4094)}`])
      assert.ok(isRepositoryPath(path), path);
  });
});

describe('parseReport', () => {
  for (const { name, json } of GOOD_REPORTS) {
    it(`returns the report as it is: ${name}`, () => assert.deepEqual(parseReport(json), JSON.parse(json)));
  }
  for (const { name, json, message } of BROKEN_REPORTS) {
    it(`names what is wrong: ${name}`, () => assert.throws(() => parseReport(json), { message: `report.json: ${message}` }));
  }
});
