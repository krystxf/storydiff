// The scripts that call GitHub, against a fake API (github.ts).
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { FakeGitHub, run } from './github.ts';
import { tempDir } from './helpers.ts';

let gh: FakeGitHub;
before(async () => (gh = await new FakeGitHub().start()));
after(async () => gh.close());

test('status.ts: calls the API that GITHUB_API_URL names (GitHub Enterprise Server)', async () => {
  const res = await run(
    'status.ts',
    {
      STORYDIFF_FLAVOR: 'android',
      STATUS_TOKEN: 't',
      GITHUB_REPOSITORY: 'o/r',
      HEAD_SHA: 'abc123',
      GITHUB_API_URL: gh.url,
      GITHUB_SERVER_URL: 'https://ghe.example',
      GITHUB_RUN_ID: '9',
    },
    { cwd: tempDir(), args: ['pending', 'Taking Android screenshots…'] },
  );
  assert.equal(res.code, 0, res.stderr);
  assert.deepEqual(gh.statuses.at(-1), {
    sha: 'abc123',
    state: 'pending',
    context: 'storydiff-android',
    description: 'Taking Android screenshots…',
    target_url: 'https://ghe.example/o/r/actions/runs/9',
  });
});
