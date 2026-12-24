/* oxlint-disable typescript/no-unsafe-assignment */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';

import type { Report } from '../scripts/lib.ts';
import { FLAVORS } from '../scripts/platforms.ts';
import { runScript, tempDir, writeScenario } from './helpers.ts';

test('evaluate.ts: DRY_RUN prints the comment and the status, APPROVALS approves', () => {
  for (const [flavor, platforms] of [
    ['ios', ['ios']],
    ['android', ['android']],
    ['react-native', ['ios', 'android']],
  ] as const) {
    const dir = tempDir();
    writeScenario(path.join(dir, 'captures'), platforms);
    const id = FLAVORS[flavor].id;
    assert.equal(runScript('diff.ts', ['--captures', 'captures', '--out', `.${id}/out`], { STORYDIFF_FLAVOR: flavor }, dir).code, 0);
    const env = {
      STORYDIFF_FLAVOR: flavor,
      DRY_RUN: '1',
      GITHUB_TOKEN: 'x',
      GITHUB_REPOSITORY: 'o/r',
      PR_NUMBER: '1',
      HEAD_SHA: '0123456789',
    };

    const blocked = runScript('evaluate.ts', [], env, dir);
    assert.equal(blocked.code, 0, blocked.stderr);
    assert.ok(blocked.stdout.startsWith(`<!-- ${id}-bot -->\n${FLAVORS[flavor].heading}\n`));
    const notTaken = `${2 * platforms.length} screenshot\\(s\\) could not be taken`;
    assert.match(blocked.stdout, new RegExp(`status=failure · ${notTaken}, ${4 * platforms.length} visual change\\(s\\) need approval`));
    assert.match(blocked.stdout, /<img src="ios__|<img src="android__/); // dry runs show file names

    // The file a story comes from changes nothing here.
    const file = path.join(dir, `.${id}`, 'out', 'report.json');
    const report: Report = JSON.parse(fs.readFileSync(file, 'utf8'));
    for (const other of [undefined, null, 'src/A.stories.tsx']) {
      fs.writeFileSync(file, JSON.stringify({ ...report, items: report.items.map((i) => ({ ...i, file: other })) }));
      assert.equal(runScript('evaluate.ts', [], env, dir).stdout, blocked.stdout);
    }

    // Approving the changes is not enough while a story could not be captured.
    const approvals = { ...env, APPROVALS: 'UI/Button,ui/card › default' };
    assert.match(runScript('evaluate.ts', [], approvals, dir).stdout, new RegExp(`status=failure · ${notTaken}\\n`));
    const reportFile = path.join(dir, `.${id}/out/report.json`);
    const { errors: _, ...withoutErrors }: Report = JSON.parse(fs.readFileSync(reportFile, 'utf8'));
    fs.writeFileSync(reportFile, JSON.stringify(withoutErrors));
    const approved = runScript('evaluate.ts', [], approvals, dir);
    assert.match(approved.stdout, new RegExp(`status=success · All ${4 * platforms.length} visual change\\(s\\) approved`));
  }
});
