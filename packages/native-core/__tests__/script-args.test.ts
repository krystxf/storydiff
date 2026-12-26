// How the scripts read their options: an option without its value stops with the usage line, and the
// capture-pr.sh of an action gives its scripts only options they know, some of them empty.

import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';

import { runScript, SCRIPTS, tempDir } from './helpers.ts';

test('diff.ts: an option without its value stops with the usage line', () => {
  const res = runScript('diff.ts', ['--captures', '--out', 'out'], {}, tempDir());
  assert.equal(res.code, 1, res.stderr);
  assert.match(res.stderr, /Usage: diff\.ts --captures <dir> --out <dir>/);
});

/** Each platform's device tool, faked: it knows one device, which is ready. */
const DEVICE_TOOLS = [
  [
    'android',
    'adb',
    `case "$*" in devices) printf 'List of devices attached\\nemulator-5554\\tdevice\\n' ;; *boot_completed) echo 1 ;; esac`,
  ],
  [
    'ios',
    'xcrun',
    `case "$*" in
      *'list devices'*) echo '{"devices":{"com.apple.CoreSimulator.SimRuntime.iOS-18-2":[{"udid":"UDID","name":"iPhone 16","state":"Booted"}]}}' ;;
      *show-sdk-version) echo 18.2 ;;
    esac`,
  ],
] as const;

for (const [platform, tool, body] of DEVICE_TOOLS) {
  test(`${platform}: capture-pr.sh runs with every optional input empty`, () => {
    const repo = tempDir();
    const bin = tempDir();
    fs.writeFileSync(path.join(bin, tool), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
    const git = (...a: string[]): string => execFileSync('git', ['-C', repo, ...a], { encoding: 'utf8' }).trim();
    git('init', '-q');
    git('config', 'user.email', 't@example.com');
    git('config', 'user.name', 't');
    git('config', 'commit.gpgsign', 'false');
    git('commit', '-q', '--allow-empty', '-m', 'no stories');

    const res = spawnSync('bash', [path.join(SCRIPTS, `../../../actions/${platform}/scripts/capture-pr.sh`)], {
      cwd: repo,
      env: { PATH: `${bin}:${process.env.PATH}`, STORYDIFF_BASE_SHA: git('rev-parse', 'HEAD'), STORYDIFF_SCHEME: 'App' },
      encoding: 'utf8',
    });
    assert.equal(res.status, 0, res.stderr);
    for (const side of ['head', 'base'])
      assert.equal(fs.readFileSync(path.join(repo, `.storydiff-${platform}/captures/${platform}/${side}/manifest.json`), 'utf8'), '[]');
  });
}
