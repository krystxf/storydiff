import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';

import * as Effect from 'effect/Effect';
import * as Fiber from 'effect/Fiber';
import * as Latch from 'effect/Latch';
import * as TestClock from 'effect/testing/TestClock';

import {
  checkManifest,
  clearOutputs,
  findStoryImport,
  parseThemes,
  progress,
  runLogged,
  shellQuote,
  splitArgs,
} from '../src/native/capture-common.ts';
import { fakeCommands } from './fake-commands.ts';
import { runEffect, tempDir } from './helpers.ts';

test('parseThemes: light and dark only, default both', () => {
  assert.deepEqual(parseThemes(undefined), ['light', 'dark']);
  assert.deepEqual(parseThemes(''), ['light', 'dark']);
  assert.deepEqual(parseThemes(' dark , light '), ['dark', 'light']);
  assert.throws(() => parseThemes('light,sepia'), /Unsupported themes "light,sepia": use light, dark or both./);
  assert.throws(() => parseThemes(', ,'), /Unsupported themes/);
});

test('shellQuote', () => {
  assert.equal(shellQuote('platform=iOS'), 'platform=iOS');
  assert.equal(shellQuote("it's here"), `'it'\\''s here'`);
});

test('findStoryImport: sources first, skipping build output and hidden folders', async () => {
  const dir = tempDir('storydiff-capture-');
  const write = (rel: string, text: string) => {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), text);
  };
  const re = /^[ \t]*import[ \t]+dev\.storydiff\b/m;
  const skip = new Set(['build']);
  write('build/gen/A.kt', 'import dev.storydiff.Story');
  write('.gradle/B.kt', 'import dev.storydiff.Story');
  write('app/src/Other.kt', 'import dev.other.Thing\n// import dev.storydiff');
  assert.equal(await runEffect(findStoryImport(dir, '.kt', re, skip)), null);
  write('app/src/main/Stories.kt', 'package x\n\nimport dev.storydiff.Story\n');
  write('app/src/main/Stories.java', 'import dev.storydiff.Story');
  assert.equal(await runEffect(findStoryImport(dir, '.kt', re, skip)), path.join(dir, 'app/src/main/Stories.kt'));
  assert.equal(await runEffect(findStoryImport(path.join(dir, 'missing'), '.kt', re, skip)), null);
});

test('clearOutputs: only the named files and PNGs', async () => {
  const dir = tempDir('storydiff-capture-');
  for (const f of ['manifest.json', 'a.png', 'gradle.log', 'keep.txt']) fs.writeFileSync(path.join(dir, f), '');
  fs.mkdirSync(path.join(dir, 'result.xcresult'));
  await runEffect(clearOutputs(dir, ['manifest.json', 'gradle.log', 'result.xcresult']));
  assert.deepEqual(fs.readdirSync(dir), ['keep.txt']);
});

/** checkManifest's problems, with its console output captured. */
async function check(dir: string, problems: string[] = []): Promise<{ problems: string[]; out: string }> {
  const lines: string[] = [];
  const orig = { log: console.log, error: console.error, warn: console.warn };
  console.log = console.error = console.warn = (msg: string) => lines.push(msg);
  try {
    await runEffect(
      checkManifest(
        { outDir: dir, platform: 'android', themes: ['light'], missingHint: ' (hint)', noStoriesWarning: 'no stories!' },
        problems,
      ),
    );
  } finally {
    Object.assign(console, orig);
  }
  return { problems, out: lines.join('\n') };
}

test('checkManifest: a good capture', async () => {
  const dir = tempDir('storydiff-capture-');
  fs.writeFileSync(path.join(dir, 'a.png'), '');
  const shot = { id: 'a--b', title: 'A', name: 'B', platform: 'android', theme: 'light', file: 'a.png' };
  fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify([shot]));
  const r = await check(dir);
  assert.deepEqual(r.problems, []);
  assert.match(r.out, /^Captured 1\/1 Android screenshots \(themes: light\), 0 failed -> /);
});

test('checkManifest: every kind of problem', async () => {
  const dir = tempDir('storydiff-capture-');
  assert.deepEqual((await check(dir)).problems, ['The test wrote no manifest.json (hint)']);

  fs.writeFileSync(path.join(dir, 'manifest.json'), '{}');
  assert.deepEqual((await check(dir)).problems, ['manifest.json is not a valid manifest: not a JSON array']);

  fs.writeFileSync(path.join(dir, 'manifest.json'), '[]');
  assert.deepEqual(await check(dir), {
    problems: [],
    out: 'Captured 0/0 Android screenshots (themes: light), 0 failed -> ' + dir + '\nno stories!',
  });
  // An earlier problem (e.g. a failed test run) silences the "no stories" warning.
  assert.doesNotMatch((await check(dir, ['build failed'])).out, /no stories!/);

  fs.writeFileSync(path.join(dir, 'ok.png'), '');
  fs.writeFileSync(
    path.join(dir, 'manifest.json'),
    JSON.stringify([
      { id: 'a', title: 'A', name: 'A', platform: 'android', theme: 'light', file: 'ok.png' },
      { id: 'a', title: 'Aボタン', name: 'A', platform: 'android', theme: 'light', file: 'ok.png' },
      { id: 'b', title: 'B', name: 'B', platform: 'ios', theme: 'light', file: 'ok.png' },
      { id: 'c', title: 'C', name: 'C', platform: 'android', theme: 'light', file: '../ok.png' },
      { id: 'd', title: 'D', name: 'D', platform: 'android', theme: 'light', file: null, error: 'boom' },
      { id: 'f', title: 'F', name: 'F', platform: 'android', theme: 'light', file: 7 },
      null,
      { id: '', title: 'E', name: 'E', platform: 'android', file: 'ok.png' },
    ]),
  );
  const r = await check(dir);
  assert.deepEqual(r.problems, [
    'manifest.json[1]: "A › A" and "Aボタン › A" have the same story id, a (light). An id keeps only the letters a-z and the digits of the title and the name: rename one of them so that these differ.',
    'manifest.json[2] (b) has platform "ios", expected "android".',
    'manifest.json[3] (c, light) points at a missing file: "../ok.png"',
    'manifest.json[5] cannot be read: Expected string | null\n  at ["file"]',
    'manifest.json[6] has no id, title, name, theme: null',
    'manifest.json[7] has no id, theme: {"id":"","title":"E","name":"E","platform":"android","file":"ok.png"}',
    '1 story failed to render.',
  ]);
  assert.match(r.out, /Captured 7\/8 Android screenshots/);
  assert.match(r.out, / {2}✗ D › D \[light\]: boom/);
});

test('runLogged: says that a command which prints nothing still runs, and keeps all it prints', async (t) => {
  const said: string[] = [];
  t.mock.method(console, 'log', (message: string) => said.push(message));
  const logFile = path.join(tempDir('storydiff-capture-'), 'build.log');
  const started = Latch.makeUnsafe();
  const commands = fakeCommands(() => {
    started.openUnsafe();
    return Effect.as(Effect.sleep('5 minutes'), { stdout: 'compiled \n', stderr: '\u001B[31mno license\u001B[0m\r\n', code: 3 });
  });
  const code = await Effect.gen(function* () {
    const summary = yield* progress;
    const onLine = (line: string): void => summary.say(line);
    const running = yield* Effect.forkChild(runLogged('gradlew', [], {}, { logFile, summary, onLine, what: () => 'building' }));
    yield* started.await;
    yield* TestClock.adjust('5 minutes');
    return yield* Fiber.join(running);
  }).pipe(Effect.provide([commands, TestClock.layer()]), runEffect);
  assert.equal(code, 3);
  // Its output and its errors are two streams: either can come first.
  assert.deepEqual(said.toSorted(), [
    '  [2m00s] still building… (0 lines of output so far)',
    '  [4m00s] still building… (0 lines of output so far)',
    '  [5m00s] compiled',
    '  [5m00s] no license',
  ]);
  assert.deepEqual(fs.readFileSync(logFile, 'utf8').split('\n').toSorted(), ['', '\u001B[31mno license\u001B[0m\r', 'compiled ']);
});

test('splitArgs: splits like a POSIX shell without expanding', () => {
  assert.deepEqual(splitArgs(''), []);
  assert.deepEqual(splitArgs("  -skipMacroValidation 'OTHER_SWIFT_FLAGS=$(inherited) -D CI'  "), [
    '-skipMacroValidation',
    'OTHER_SWIFT_FLAGS=$(inherited) -D CI',
  ]);
  assert.deepEqual(splitArgs('--stacktrace -Dorg.gradle.jvmargs="-Xmx4g -Dx=\\"y\\"" a\\ b'), [
    '--stacktrace',
    '-Dorg.gradle.jvmargs=-Xmx4g -Dx="y"',
    'a b',
  ]);
  assert.deepEqual(splitArgs(`"" ''`), ['', '']);
  assert.throws(() => splitArgs("CODE_SIGNING_ALLOWED='NO"), /Unterminated ' quote/);
});
