// The fake GitHub (github.ts), and how the scripts call it: the address and the token. What evaluate.ts
// does there is in evaluate-*.test.ts.

import assert from 'node:assert/strict';
import http from 'node:http';
import { after, before, describe, it } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';

import { FakeGitHub, run } from './github.ts';
import { tempDir } from './helpers.ts';

let gh: FakeGitHub;
before(async () => (gh = await new FakeGitHub().start()));
after(async () => gh.close());

describe('the fake GitHub', () => {
  it('reads a character that is split between two chunks of a request', async () => {
    const bytes = Buffer.from(JSON.stringify({ body: 'ボタン' }));
    const half = bytes.indexOf(Buffer.from('ボ')) + 1; // inside the character
    const req = http.request(`${gh.url}/repos/o/r/issues/1/comments`, { method: 'POST' });
    const answered = new Promise((resolve, reject) => {
      req.on('response', (res) => res.resume().on('end', resolve)).on('error', reject);
    });
    req.write(bytes.subarray(0, half));
    await sleep(50); // so that the halves arrive apart
    req.end(bytes.subarray(half));
    await answered;
    assert.equal(gh.comments.at(-1)?.body, 'ボタン');
  });
});

describe('status.ts', () => {
  it('calls the API that GITHUB_API_URL names (GitHub Enterprise Server)', async () => {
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
});

describe('a token with a line break in it', () => {
  // fetch() repeats a header that it refuses in its error.
  const [first, second] = ['ghp_firstHalf', 'secondHalf'];
  const runs = (script: string, token: string) =>
    run(
      script,
      {
        STORYDIFF_FLAVOR: 'ios',
        GITHUB_TOKEN: token,
        STATUS_TOKEN: token,
        GITHUB_REPOSITORY: 'o/r',
        PR_NUMBER: '1',
        HEAD_SHA: 'abc123',
        GITHUB_API_URL: gh.url,
      },
      { cwd: tempDir(), args: script === 'status.ts' ? ['pending', 'Working…'] : [] },
    );

  for (const script of ['status.ts', 'evaluate.ts']) {
    it(`is not printed by ${script}`, async () => {
      // The last three end in white space that fetch() does not leave out.
      const ends = ['\u00a0', '\v', '\f'].map((end) => `${first}\n${end}`);
      for (const token of [`${first}\n${second}`, `\n${first}`, `${first} ${second}\n`, ...ends]) {
        const { stdout, stderr } = await runs(script, token);
        assert.match(stdout + stderr, /The GitHub token has a line break, a space or another character that no token has/);
        assert.doesNotMatch(stdout + stderr, /firstHalf|secondHalf/);
      }
    });
  }

  it('is fine at the end: fetch() leaves it out', async () => {
    gh.statuses = [];
    await runs('status.ts', `${first}\n`);
    assert.equal(gh.statuses.length, 1);
  });
});
