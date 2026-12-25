// The upload script, with a stand-in for the GitHub CLI: it reads each upload comment back for the
// hosted image URLs, also when the first reads fail, and deletes these comments with --cleanup.
//
//   pnpm --filter storydiff-cli test

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { before, describe, it } from 'node:test';
import { pathToFileURL } from 'node:url';

import { ok, script, tempDir, type Result } from './helpers.ts';

const tmp = tempDir('storydiff-upload-cleanup-');

const URL_AFTER = 'https://github.com/user-attachments/assets/after';
const COMMENT = JSON.stringify({ body: `![storydiff-0](${URL_AFTER})` });
const REPORT = {
  totals: { changed: 0, added: 1, removed: 0, unchanged: 0 },
  items: [{ key: 'k', title: 'UI/Button', name: 'Primary', theme: 'light', status: 'added', images: { after: 'after.png' } }],
  minPixels: 20,
};

/** Run the script with a gh that answers the first `failures` reads of the comment with `status`, then with `answer`. */
function upload(failures: number, { status = 404, answer = COMMENT, token = 'user-token', input = REPORT } = {}) {
  const dir = tempDir('storydiff-upload-');
  const reportFile = path.join(dir, 'report.json');
  const reads = path.join(dir, 'reads.log');
  const pauses = path.join(dir, 'pauses.log');
  const preload = path.join(dir, 'no-pause.mjs');
  fs.writeFileSync(reportFile, JSON.stringify(input));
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
  const result = script('publish-attachments.ts', [], dir, {
    PATH: `${dir}${path.delimiter}${process.env.PATH}`,
    NODE_OPTIONS: `--import=${pathToFileURL(preload).href}`,
    GITHUB_REPOSITORY: 'acme/app',
    PR_NUMBER: '7',
    GH_TOKEN: token,
    STATUS_TOKEN: '',
    REPORT: reportFile,
  });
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
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(r.report, { ...REPORT, imageUrls: { 'after.png': URL_AFTER } });
    assert.deepEqual(
      r.reads,
      Array.from({ length: 3 }, () => 'api repos/acme/app/issues/comments/101'),
    );
    assert.deepEqual(r.pauses, [1000, 2000]);
  });

  it('gives up after 5 tries, and says which comment GitHub did not return', () => {
    const r = upload(99);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /^GitHub did not return the upload comment 101 after 5 tries$/m);
    assert.equal(r.reads.length, 5);
    assert.deepEqual(r.pauses, [1000, 2000, 3000, 4000]);
  });

  it('fails at once for any other error', () => {
    for (const status of [403, 500]) {
      const r = upload(99, { status });
      assert.equal(r.status, 1);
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
      assert.equal(r.status, 1);
      assert.ok(r.stderr.endsWith(`GitHub's answer for the upload comment 101 is not a comment: ${end}\n`), r.stderr);
      assert.ok(!r.stderr.includes('user-token'));
      assert.equal(r.reads.length, 1);
      assert.deepEqual(r.pauses, []);
    }
  });
});

it('publish-attachments.ts is the same file in native-core, which has its own copy', () => {
  const read = (file: string): string => fs.readFileSync(path.join(import.meta.dirname, '../..', file), 'utf8');
  assert.equal(read('native-core/scripts/publish-attachments.ts'), read('cli/src/publish-attachments.ts'));
});

describe('the attachment token', () => {
  it('is not needed when no story has changed: Dependabot does not get it', () => {
    const input = {
      ...REPORT,
      totals: { ...REPORT.totals, added: 0, unchanged: 1 },
      items: REPORT.items.map((i) => ({ ...i, status: 'unchanged' })),
    };
    const r = upload(0, { token: '', input });
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(r.report, { ...input, imageUrls: {} });
  });

  it('must be there, and be of a user, when there is one', () => {
    for (const token of ['', 'ghs_actions']) {
      const r = upload(0, { token });
      assert.equal(r.status, 1);
      assert.match(r.stderr, /^Set attachment-token to a user PAT/);
    }
  });
});

describe('upload cleanup', () => {
  // A stand-in for the GitHub CLI that records how it was called.
  const bin = path.join(tmp, 'bin');
  const calls = path.join(tmp, 'gh-calls.log');
  const cleanup = (cwd: string): Result =>
    script('publish-attachments.ts', ['--cleanup'], cwd, {
      PATH: `${bin}${path.delimiter}${process.env.PATH}`,
      GH_CALLS: calls,
      GITHUB_REPOSITORY: 'acme/app',
      PR_NUMBER: '7',
    });

  before(() => {
    fs.mkdirSync(bin, { recursive: true });
    fs.writeFileSync(
      path.join(bin, 'gh'),
      '#!/bin/sh\nif [ "$1 $2 $3" = "pr comment --help" ]; then echo "--attach"; exit 0; fi\necho "$*" >> "$GH_CALLS"\n',
      { mode: 0o755 },
    );
  });

  it('does nothing when the run failed before a report existed', () => {
    const cwd = path.join(tmp, 'no-report');
    fs.mkdirSync(cwd);
    ok(cleanup(cwd));
    assert.ok(!fs.existsSync(calls));
  });

  it('deletes the temporary upload comments', () => {
    const cwd = path.join(tmp, 'uploaded');
    fs.mkdirSync(path.join(cwd, '.storydiff', 'out'), { recursive: true });
    fs.writeFileSync(path.join(cwd, '.storydiff', 'out', 'upload-comments.json'), '["101","102"]');
    ok(cleanup(cwd));
    assert.deepEqual(fs.readFileSync(calls, 'utf8').trim().split('\n'), [
      'api --method DELETE repos/acme/app/issues/comments/101',
      'api --method DELETE repos/acme/app/issues/comments/102',
    ]);
  });
});
