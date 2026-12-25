// status.ts against a fake API (github.ts), and the token that it and evaluate.ts send.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { pullRequest } from './evaluate.ts';
import { run } from './github.ts';

const { tmp, gh } = pullRequest();

describe('status.ts', () => {
  it('calls the API that GITHUB_API_URL names (GitHub Enterprise Server)', async () => {
    const env = {
      STATUS_TOKEN: 't',
      GITHUB_REPOSITORY: 'o/r',
      HEAD_SHA: 'abc123',
      GITHUB_API_URL: gh.url,
      GITHUB_SERVER_URL: 'https://ghe.example',
    };
    const res = await run('status.ts', { ...env, GITHUB_RUN_ID: '9' }, { cwd: tmp, args: ['pending', 'Building Storybook…'] });
    assert.equal(res.code, 0, res.stderr);
    assert.deepEqual(gh.statuses.at(-1), {
      sha: 'abc123',
      state: 'pending',
      context: 'storydiff',
      description: 'Building Storybook…',
      target_url: 'https://ghe.example/o/r/actions/runs/9',
    });
  });

  it('names the request and the reason when there is no connection', async () => {
    const env = { STATUS_TOKEN: 't', GITHUB_REPOSITORY: 'o/r', HEAD_SHA: 'abc123', GITHUB_API_URL: 'http://127.0.0.1:2' }; // nothing listens there
    const { stderr } = await run('status.ts', env, { cwd: tmp, args: ['pending', 'Working…'] });
    assert.match(stderr, /: POST http:\/\/127\.0\.0\.1:2\/repos\/o\/r\/statuses\/abc123: Error: connect ECONNREFUSED/);
  });
});

describe('a token with a line break in it', () => {
  // fetch() repeats a header that it refuses in its error.
  const [first, second] = ['ghp_firstHalf', 'secondHalf'];
  const runs = (script: string, token: string) =>
    run(
      script,
      {
        GITHUB_TOKEN: token,
        STATUS_TOKEN: token,
        GITHUB_REPOSITORY: 'o/r',
        PR_NUMBER: '1',
        HEAD_SHA: 'abc123',
        GITHUB_API_URL: gh.url,
      },
      { cwd: tmp, args: script === 'status.ts' ? ['pending', 'Working…'] : [] },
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
