// The upload script reads each upload comment back for the hosted image URLs, with a stand-in for
// the GitHub CLI whose first reads fail.
//
//   pnpm --filter @storydiff/native-core test

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { pathToFileURL } from 'node:url';

import { runScript, tempDir } from './helpers.ts';

const URL_AFTER = 'https://github.com/user-attachments/assets/after';
const COMMENT = JSON.stringify({ body: `![storydiff-0](${URL_AFTER})` });
const REPORT = {
  totals: { changed: 0, added: 1, removed: 0, unchanged: 0 },
  items: [{ key: 'k', title: 'UI/Button', name: 'Primary', theme: 'light', status: 'added', images: { after: 'after.png' } }],
  minPixels: 20,
};

/** Run the script with a gh that answers the first `failures` reads of the comment with `status`, then with `answer`. */
function upload(failures: number, { status = 404, answer = COMMENT } = {}) {
  const dir = tempDir('storydiff-upload-');
  const reportFile = path.join(dir, 'report.json');
  const reads = path.join(dir, 'reads.log');
  const pauses = path.join(dir, 'pauses.log');
  const preload = path.join(dir, 'no-pause.mjs');
  fs.writeFileSync(reportFile, JSON.stringify(REPORT));
  fs.writeFileSync(path.join(dir, 'after.png'), 'png');
  // The script's pauses are written down and not waited for.
  fs.writeFileSync(
    preload,
    `import fs from 'node:fs';
const wait = globalThis.setTimeout;
globalThis.setTimeout = (fn, ms) => (fs.appendFileSync(${JSON.stringify(pauses)}, ms + '\\n'), wait(fn, 0));
`,
  );
  fs.writeFileSync(
    path.join(dir, 'gh'),
    `#!/bin/sh
if [ "$1 $2 $3" = "pr comment --help" ]; then echo "--attach"; exit 0; fi
if [ "$1 $2" = "pr comment" ]; then echo "https://github.com/acme/app/pull/7#issuecomment-101"; exit 0; fi
echo "$*" >> "${reads}"
if [ "$(wc -l < "${reads}")" -le ${failures} ]; then echo "gh: Failed (HTTP ${status})" >&2; exit 1; fi
printf '%s' '${answer}'
`,
    { mode: 0o755 },
  );
  const result = runScript(
    'publish-attachments.ts',
    [],
    {
      PATH: `${dir}${path.delimiter}${process.env.PATH}`,
      NODE_OPTIONS: `--import=${pathToFileURL(preload).href}`,
      GITHUB_REPOSITORY: 'acme/app',
      PR_NUMBER: '7',
      GH_TOKEN: 'user-token',
      STATUS_TOKEN: '',
      STORYDIFF_FLAVOR: 'ios',
      REPORT: reportFile,
    },
    dir,
  );
  const lines = (file: string): string[] => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8').trim().split('\n') : []);
  const report: unknown = JSON.parse(fs.readFileSync(reportFile, 'utf8'));
  return {
    ...result,
    reads: lines(reads),
    pauses: lines(pauses).map(Number),
    report,
  };
}

describe('reading an upload comment back', () => {
  it('asks again while GitHub does not have the comment yet', () => {
    const r = upload(2);
    assert.equal(r.code, 0, r.stderr);
    assert.deepEqual(r.report, { ...REPORT, imageUrls: { 'after.png': URL_AFTER } });
    assert.deepEqual(
      r.reads,
      Array.from({ length: 3 }, () => 'api repos/acme/app/issues/comments/101'),
    );
    assert.deepEqual(r.pauses, [1000, 2000]);
  });

  it('gives up after 5 tries, and says which comment GitHub did not return', () => {
    const r = upload(99);
    assert.equal(r.code, 1);
    assert.match(r.stderr, /^GitHub did not return the upload comment 101 after 5 tries$/m);
    assert.equal(r.reads.length, 5);
    assert.deepEqual(r.pauses, [1000, 2000, 3000, 4000]);
  });

  it('fails at once for any other error', () => {
    for (const status of [403, 500]) {
      const r = upload(99, { status });
      assert.equal(r.code, 1);
      assert.match(r.stderr, new RegExp(`Command failed \\(exit code 1\\): gh api [^]*HTTP ${status}`));
      assert.equal(r.reads.length, 1);
      assert.deepEqual(r.pauses, []);
    }
  });

  it('shows the start of an answer that is not a comment', () => {
    const page = `<!DOCTYPE html>\n<title>Unicorn!</title> authorization: token user-token ${'x'.repeat(200)}`;
    const shown = JSON.stringify(page.replace('user-token', '***').slice(0, 200));
    for (const [answer, end] of [
      [page, shown],
      ['', '""'],
      ['{"message":"Moved"}', JSON.stringify('{"message":"Moved"}')],
    ]) {
      const r = upload(0, { answer });
      assert.equal(r.code, 1);
      assert.ok(r.stderr.endsWith(`GitHub's answer for the upload comment 101 is not a comment: ${end}\n`), r.stderr);
      assert.ok(!r.stderr.includes('user-token'));
      assert.equal(r.reads.length, 1);
      assert.deepEqual(r.pauses, []);
    }
  });
});
