// The instrumented test on the device, through adb: installing its APKs, running it, and copying the
// screenshots it wrote.

import path from 'node:path';

import * as Effect from 'effect/Effect';
import { FileSystem } from 'effect/FileSystem';

import { runLogged, shellQuote as quote, type Progress } from '../../../packages/native-core/scripts/capture-common.ts';
import { Failure, output, outputBytes } from '../../../packages/native-core/scripts/runtime.ts';

/** Where StoryCapture writes, relative to the app's data folder. */
const DEVICE_DIR = 'files/storydiff';

/** Run adb, with its own errors on the console. Gives what it printed. */
const adb = (adbPath: string, args: string[]) => output(adbPath, args, { stderr: 'inherit' });

/** Install the APKs of `packages`: without STORYDIFF_KEEP_APP after what is left of them on the device is gone. */
export const installApks = Effect.fnUntraced(function* (
  adbPath: string,
  apks: string[],
  packages: (string | null)[],
  say: Progress['say'],
) {
  say(`Installing ${apks.map((f) => path.basename(f)).join(' and ')} on ${process.env.ANDROID_SERIAL || 'the device'}…`);
  if (process.env.STORYDIFF_KEEP_APP !== 'true') {
    for (const pkg of packages) {
      // A clean slate: no data or files from the other commit's run. Fails when it is not installed.
      if (pkg) yield* Effect.ignore(adb(adbPath, ['uninstall', pkg]));
    }
  }
  for (const apk of apks) {
    yield* Effect.mapError(
      output(adbPath, ['install', '-r', '-t', '-d', apk]),
      (cause) => new Failure({ message: `adb install ${path.basename(apk)} failed: ${(cause.stderr || cause.message).trim()}`, cause }),
    );
  }
});

/** What runs the tests of `testPackage`, and the package whose process they run in. */
export const testRunner = Effect.fnUntraced(function* (adbPath: string, testPackage: string) {
  const [, , runner, targetPackage] =
    (yield* adb(adbPath, ['shell', 'pm', 'list', 'instrumentation']))
      .split('\n')
      .map((l) => l.trim().match(/^instrumentation:([^/\s]+)\/(\S+) \(target=([^)]+)\)$/))
      .find((m) => m?.[1] === testPackage) ?? [];
  if (!runner || !targetPackage)
    return yield* new Failure({
      message: `${testPackage} has no instrumentation after installing it. Set testInstrumentationRunner in the module's defaultConfig.`,
    });
  return { runner: `${testPackage}/${runner}`, targetPackage };
});

/** Says what of the test's output is worth it, line by line, and knows whether the test passed. */
const testSummary = (say: Progress['say']) => {
  let isInstrumentOk = false;
  let isInFailure = false;
  const onLine = (line: string): void => {
    if (/^OK \(\d+ tests?\)/.test(line)) {
      isInstrumentOk = true;
      return say(line);
    }
    if (/^(FAILURES!!!|Tests run: |INSTRUMENTATION_(RESULT|FAILED|ABORTED)|Process crashed)/.test(line)) return say(line);
    if (/^\d+\) /.test(line) || line.startsWith('Error in ')) {
      isInFailure = true;
      return say(line);
    }
    if (isInFailure) {
      if (/^\s+at /.test(line) || !line) return;
      if (/^\S.*(Error|Exception)|^ {2}\S/.test(line)) return say(`  ${line}`);
      isInFailure = false;
    }
    if (line.startsWith('Storydiff: ')) say(line);
  };
  return { onLine, isOk: () => isInstrumentOk };
};

type TestRun = {
  adbPath: string;
  appDir: string;
  /** The package and the class that run the tests. */
  runner: string;
  /** The package in whose process they run. */
  targetPackage: string;
  /** The class of the test, or '' for all. */
  test: string;
  themes: string[];
  ignoreStoryNames: string;
  logFile: string;
  logcatFile: string;
  summary: Progress;
};

/** Run the test, with its output in one log and the device's in another. */
export const runTest = Effect.fnUntraced(function* ({
  adbPath,
  appDir,
  runner,
  targetPackage,
  test,
  themes,
  ignoreStoryNames,
  logFile,
  logcatFile,
  summary,
}: TestRun) {
  const fs = yield* FileSystem;
  const { say } = summary;
  // Images of the other commit's run must not pass for this one's, should the test end before it writes any.
  yield* Effect.ignore(adb(adbPath, ['shell', 'run-as', targetPackage, 'rm', '-rf', DEVICE_DIR]));
  const instrumentArgs = [
    'am',
    'instrument',
    '-w',
    ...(test ? ['-e', 'class', test] : []),
    '-e',
    'storydiffThemes',
    themes.join(','),
    '-e',
    'storydiffIgnoreStoryNames',
    ignoreStoryNames,
    runner,
  ];
  // adb shell joins its arguments and the device's shell splits them again: quote each one.
  const deviceCommand = instrumentArgs.map((a) => `'${a.replaceAll("'", `'\\''`)}'`).join(' ');
  // The CLI sets it, true or false, and its device can be somebody's own: of its log only the app's part is saved, and nothing is cleared.
  const since = process.env.STORYDIFF_KEEP_APP ? (yield* adb(adbPath, ['shell', 'date', '+%s'])).trim() : '';
  if (!since) yield* Effect.ignore(adb(adbPath, ['logcat', '-c'])); // some devices don't allow clearing the log
  say(`Running: adb shell ${instrumentArgs.map(quote).join(' ')}`);
  say(`  full output: ${logFile}`);
  const { onLine, isOk } = testSummary(say);
  const exitCode = yield* runLogged(
    adbPath,
    ['shell', deviceCommand],
    { cwd: appDir },
    { logFile, summary, onLine, what: () => 'running the test' },
  ).pipe(Effect.onInterrupt(() => Effect.ignore(adb(adbPath, ['shell', 'am', 'force-stop', targetPackage])))); // or the test goes on in the device
  // The device's log is a nice-to-have.
  yield* Effect.ignore(
    Effect.gen(function* () {
      const uid = since && (yield* adb(adbPath, ['shell', 'run-as', targetPackage, 'id', '-u'])).trim();
      const ofApp = since ? ['-T', `${since}.0`, `--uid=${uid}`] : [];
      yield* fs.writeFile(logcatFile, yield* outputBytes(adbPath, ['logcat', '-d', ...ofApp], { stderr: 'inherit' }));
    }),
  );
  return { exitCode, isOk: isOk() };
});

/** Copy the screenshots and the manifest that the test wrote to `outDir`. */
export const copyScreenshots = Effect.fnUntraced(function* (adbPath: string, targetPackage: string, outDir: string) {
  const fs = yield* FileSystem;
  const files = yield* output(adbPath, ['shell', 'run-as', targetPackage, 'ls', DEVICE_DIR]).pipe(
    Effect.map((said) => said.split('\n').map((l) => l.trim())),
    Effect.catch(({ stdout, stderr }) => {
      const reason = (stdout || stderr).trim();
      console.error(
        `Couldn't list ${DEVICE_DIR} of ${targetPackage}${reason ? ` (${reason})` : ''}. run-as needs a debuggable variant, like debug.`,
      );
      return Effect.succeed([]);
    }),
  );
  for (const f of files) {
    if (f !== 'manifest.json' && !/^[\w.-]+\.png$/.test(f)) continue;
    const bytes = yield* outputBytes(adbPath, ['exec-out', 'run-as', targetPackage, 'cat', `${DEVICE_DIR}/${f}`], { stderr: 'inherit' });
    yield* fs.writeFile(path.join(outDir, f), bytes);
  }
});
