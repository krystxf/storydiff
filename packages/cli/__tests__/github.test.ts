// The scripts that call GitHub (status.ts, evaluate.ts), against a fake API (github.ts). No
// browser and no Storybook: the reports are written by hand.
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { FakeGitHub, run } from './github.ts';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'storydiff-github-'));
let gh: FakeGitHub;
before(async () => (gh = await new FakeGitHub().start()));
after(async () => {
  await gh.close();
  fs.rmSync(tmp, { recursive: true, force: true });
});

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
});
