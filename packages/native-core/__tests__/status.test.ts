import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import { captureFailure } from '../scripts/status.ts';
import { tempDir } from './helpers.ts';

const captures = (): string => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'storydiff-status-'));
  test.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.mkdirSync(path.join(dir, 'head'));
  fs.writeFileSync(path.join(dir, 'head', 'metro.log'), '');
  return dir;
};

test('captureFailure: a capture that did not finish says so', () => {
  assert.deepEqual(captureFailure('iOS', captures()), { description: 'iOS screenshots did not finish. Open the run for details.' });
  assert.deepEqual(captureFailure('iOS', path.join(os.tmpdir(), 'storydiff-no-such-folder')), {
    description: 'iOS screenshots did not finish. Open the run for details.',
  });
});

test('captureFailure: an app that did not render the stories is no visual change', () => {
  const dir = captures();
  fs.mkdirSync(path.join(dir, 'base'));
  fs.writeFileSync(path.join(dir, 'base', 'stuck-screen.png'), '');
  const failure = captureFailure('Android', dir);
  assert.equal(
    failure.description,
    'Android: the app did not render the stories (the same screen for each). Not a visual change: re-run the job.',
  );
  assert.ok(failure.description.length <= 140, 'GitHub cuts a status description at 140 characters');
  assert.equal(
    failure.error,
    'Android: the app did not render the stories. The screen stayed the same from story to story (it is saved as ' +
      'base/stuck-screen.png in the logs artifact). This is not a visual change. Re-run the job; if it happens again, ' +
      "look for the app's error in metro.log.",
  );

  // As the action runs it: the error becomes an annotation of the run.
  const res = spawnSync(
    process.execPath,
    ['--disable-warning=ExperimentalWarning', path.join(import.meta.dirname, '../scripts/status.ts'), 'capture-failed', 'Android', dir],
    { env: { PATH: process.env.PATH ?? '', STORYDIFF_FLAVOR: 'react-native' }, encoding: 'utf8' },
  );
  assert.equal(res.status, 0, res.stderr);
  assert.equal(res.stdout, `::error::${failure.error}\n`);
});

test('status.ts: runs before the packages are installed', () => {
  // Somewhere without node_modules, laid out like the action: package.json's "type": "module" makes the .ts files ES modules.
  const dir = tempDir();
  fs.cpSync(path.join(import.meta.dirname, '..', 'scripts'), path.join(dir, 'scripts'), { recursive: true });
  fs.copyFileSync(path.join(import.meta.dirname, '..', 'package.json'), path.join(dir, 'package.json'));
  const res = spawnSync(process.execPath, ['--disable-warning=ExperimentalWarning', path.join(dir, 'scripts/status.ts'), 'pending', 'x'], {
    env: { PATH: process.env.PATH ?? '', STORYDIFF_FLAVOR: 'ios' },
    encoding: 'utf8',
  });
  assert.equal(res.status, 0, res.stderr);
});

test('status.ts: names the request and the reason when there is no connection', () => {
  const res = spawnSync(
    process.execPath,
    ['--disable-warning=ExperimentalWarning', path.join(import.meta.dirname, '../scripts/status.ts'), 'pending', 'x'],
    {
      env: {
        PATH: process.env.PATH ?? '',
        STORYDIFF_FLAVOR: 'ios',
        STATUS_TOKEN: 't',
        GITHUB_REPOSITORY: 'o/r',
        HEAD_SHA: 'abc123',
        GITHUB_API_URL: 'http://127.0.0.1:2', // nothing listens there
      },
      encoding: 'utf8',
    },
  );
  assert.match(res.stderr, /: POST http:\/\/127\.0\.0\.1:2\/repos\/o\/r\/statuses\/abc123: Error: connect ECONNREFUSED/);
});
