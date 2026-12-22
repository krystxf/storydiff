import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';

import { checkManifest, clearOutputs, findStoryImport, parseThemes, shellQuote, stringArg } from '../scripts/capture-common.ts';
import { SCRIPTS, png, tempDir, writeCapture } from './helpers.ts';

test('parseThemes: light and dark only, default both', () => {
  assert.deepEqual(parseThemes(undefined), ['light', 'dark']);
  assert.deepEqual(parseThemes(''), ['light', 'dark']);
  assert.deepEqual(parseThemes(' dark , light '), ['dark', 'light']);
  assert.throws(() => parseThemes('light,sepia'), /Unsupported themes "light,sepia": use light, dark or both./);
  assert.throws(() => parseThemes(', ,'), /Unsupported themes/);
});

test('stringArg and shellQuote', () => {
  assert.equal(stringArg({ a: ' x ', b: true }, 'a'), 'x');
  assert.equal(stringArg({ a: ' x ', b: true }, 'b'), '');
  assert.equal(stringArg({}, 'c'), '');
  assert.equal(shellQuote('platform=iOS'), 'platform=iOS');
  assert.equal(shellQuote("it's here"), `'it'\\''s here'`);
});

test('findStoryImport: sources first, skipping build output and hidden folders', () => {
  const dir = tempDir();
  const write = (rel: string, text: string) => {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), text);
  };
  const re = /^[ \t]*import[ \t]+dev\.storydiff\b/m;
  const skip = new Set(['build']);
  write('build/gen/A.kt', 'import dev.storydiff.Story');
  write('.gradle/B.kt', 'import dev.storydiff.Story');
  write('app/src/Other.kt', 'import dev.other.Thing\n// import dev.storydiff');
  assert.equal(findStoryImport(dir, '.kt', re, skip), null);
  write('app/src/main/Stories.kt', 'package x\n\nimport dev.storydiff.Story\n');
  write('app/src/main/Stories.java', 'import dev.storydiff.Story');
  assert.equal(findStoryImport(dir, '.kt', re, skip), path.join(dir, 'app/src/main/Stories.kt'));
  assert.equal(findStoryImport(path.join(dir, 'missing'), '.kt', re, skip), null);
});

test('clearOutputs: only the named files and PNGs', () => {
  const dir = tempDir();
  for (const f of ['manifest.json', 'a.png', 'gradle.log', 'keep.txt']) fs.writeFileSync(path.join(dir, f), '');
  fs.mkdirSync(path.join(dir, 'result.xcresult'));
  clearOutputs(dir, ['manifest.json', 'gradle.log', 'result.xcresult']);
  assert.deepEqual(fs.readdirSync(dir), ['keep.txt']);
});

/** checkManifest's problems, with its console output captured. */
function check(dir: string, problems: string[] = []): { problems: string[]; out: string } {
  const lines: string[] = [];
  const orig = { log: console.log, error: console.error, warn: console.warn };
  console.log = console.error = console.warn = (msg: string) => lines.push(msg);
  try {
    checkManifest(
      { outDir: dir, platform: 'android', themes: ['light'], missingHint: ' (hint)', noStoriesWarning: 'no stories!' },
      problems,
    );
  } finally {
    Object.assign(console, orig);
  }
  return { problems, out: lines.join('\n') };
}

test('checkManifest: a good capture', () => {
  const dir = tempDir();
  writeCapture(dir, 'android', [{ id: 'a--b', title: 'A', name: 'B', theme: 'light', png: png(2, 2, [0, 0, 0, 255]) }]);
  const r = check(dir);
  assert.deepEqual(r.problems, []);
  assert.match(r.out, /^Captured 1\/1 Android screenshots \(themes: light\), 0 failed -> /);
});

test('checkManifest: every kind of problem', () => {
  const dir = tempDir();
  assert.deepEqual(check(dir).problems, ['The test wrote no manifest.json (hint)']);

  fs.writeFileSync(path.join(dir, 'manifest.json'), '{}');
  assert.deepEqual(check(dir).problems, ['manifest.json is not a valid manifest: not a JSON array']);

  fs.writeFileSync(path.join(dir, 'manifest.json'), '[]');
  assert.deepEqual(check(dir), {
    problems: [],
    out: 'Captured 0/0 Android screenshots (themes: light), 0 failed -> ' + dir + '\nno stories!',
  });
  // An earlier problem (e.g. a failed test run) silences the "no stories" warning.
  assert.doesNotMatch(check(dir, ['build failed']).out, /no stories!/);

  fs.writeFileSync(path.join(dir, 'ok.png'), '');
  fs.writeFileSync(
    path.join(dir, 'manifest.json'),
    JSON.stringify([
      { id: 'a', title: 'A', name: 'A', platform: 'android', theme: 'light', file: 'ok.png' },
      { id: 'a', title: 'Aボタン', name: 'A', platform: 'android', theme: 'light', file: 'ok.png' },
      { id: 'b', title: 'B', name: 'B', platform: 'ios', theme: 'light', file: 'ok.png' },
      { id: 'c', title: 'C', name: 'C', platform: 'android', theme: 'light', file: '../ok.png' },
      { id: 'd', title: 'D', name: 'D', platform: 'android', theme: 'light', file: null, error: 'boom' },
      { id: '', title: 'E', name: 'E', platform: 'android', file: 'ok.png' },
    ]),
  );
  const r = check(dir);
  assert.deepEqual(r.problems, [
    'manifest.json[1]: "A › A" and "Aボタン › A" have the same story id, a (light). An id keeps only the letters a-z and the digits of the title and the name: rename one of them so that these differ.',
    'manifest.json[2] (b) has platform "ios", expected "android".',
    'manifest.json[3] (c, light) points at a missing file: "../ok.png"',
    'manifest.json[5] has no id, theme: {"id":"","title":"E","name":"E","platform":"android","file":"ok.png"}',
    '1 story failed to render.',
  ]);
  assert.match(r.out, /Captured 5\/6 Android screenshots/);
  assert.match(r.out, / {2}✗ D › D \[light\]: boom/);
});

test('capture-head-and-base.sh: head, then base, then the checkout is restored', () => {
  const repo = tempDir();
  const git = (...a: string[]) => execFileSync('git', ['-C', repo, ...a], { encoding: 'utf8' }).trim();
  git('init', '-q');
  git('config', 'user.email', 't@example.com');
  git('config', 'user.name', 't');
  fs.writeFileSync(path.join(repo, 'version.txt'), 'base');
  git('add', '.');
  git('commit', '-qm', 'base');
  const base = git('rev-parse', 'HEAD');
  fs.writeFileSync(path.join(repo, 'version.txt'), 'head');
  git('commit', '-qam', 'head');
  const head = git('rev-parse', 'HEAD');

  // A fake capture command: records which commit it saw, in --out.
  const fake = path.join(tempDir(), 'capture.sh');
  fs.writeFileSync(
    fake,
    '#!/usr/bin/env bash\nset -eu\nmkdir -p "$3"\necho "$1:$(cat version.txt)" > "$3/seen"\n[ "$(cat version.txt)" != "${FAIL_ON:-}" ]\n',
  );
  const run = (env: Record<string, string> = {}) =>
    spawnSync('bash', [path.join(SCRIPTS, 'capture-head-and-base.sh'), 'caps', 'bash', fake, 'arg'], {
      cwd: repo,
      encoding: 'utf8',
      env: { PATH: process.env.PATH ?? '', STORYDIFF_BASE_SHA: base, ...env },
    });

  let res = run();
  assert.equal(res.status, 0, res.stderr);
  assert.equal(fs.readFileSync(path.join(repo, 'caps/head/seen'), 'utf8'), 'arg:head\n');
  assert.equal(fs.readFileSync(path.join(repo, 'caps/base/seen'), 'utf8'), 'arg:base\n');
  assert.match(res.stdout, /Capturing the PR head…\nCapturing the base commit [0-9a-f]{7}…/);
  assert.equal(git('rev-parse', 'HEAD'), head);
  assert.equal(fs.readFileSync(path.join(repo, 'version.txt'), 'utf8'), 'head');

  // A failing base capture fails the script and still restores the checkout.
  res = run({ FAIL_ON: 'base' });
  assert.notEqual(res.status, 0);
  assert.equal(git('rev-parse', 'HEAD'), head);

  res = run({ STORYDIFF_BASE_SHA: '' });
  assert.equal(res.status, 1);
  assert.match(res.stderr, /Usage: /);
});
