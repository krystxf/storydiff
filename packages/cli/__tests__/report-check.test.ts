import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';

import { BROKEN_REPORTS, GOOD_REPORTS } from '../../native-core/__tests__/reports.ts';
import { isRepositoryPath, parseReport, quoted } from '../src/report-check.ts';

describe('isRepositoryPath', () => {
  it('takes any name that git can list, up to the longest path there is', () => {
    for (const path of ['a', '.storybook/a.tsx', 'a/..b/...', 'a b/[c]/ボタン.tsx', 'C:/a', `a/${'b'.repeat(4094)}`])
      assert.ok(isRepositoryPath(path), path);
  });
});

it('quoted: leaves nothing in the log that is a command to GitHub', () => {
  assert.equal(quoted('b.png\n::error::x ##[error]y'), String.raw`"b.png\n::error::x ##\u005berror]y"`);
});

describe('parseReport', () => {
  for (const { name, json } of GOOD_REPORTS) {
    it(`returns the report as it is: ${name}`, () => assert.deepEqual(parseReport(json), JSON.parse(json)));
  }
  for (const { name, json, message } of BROKEN_REPORTS) {
    it(`names what is wrong: ${name}`, () => assert.throws(() => parseReport(json), { message: `report.json: ${message}` }));
  }

  it('is the same file in native-core, which has its own copy', () => {
    const read = (file: string): string => fs.readFileSync(path.join(import.meta.dirname, '../..', file), 'utf8');
    assert.equal(read('native-core/scripts/report-check.ts'), read('cli/src/report-check.ts'));
  });
});
