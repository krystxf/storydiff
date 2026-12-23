// Run the Storydiff instrumented test for the checked-out commit and check the screenshots it wrote.
//
//   node capture.ts --out <dir> [--app-dir .] [--module app] [--variant debug]
//                    [--test com.example.StorydiffTest] [--themes light,dark]
//
// Env: ANDROID_SERIAL                adb device to use (needed when several are connected)
//      STORYDIFF_IGNORE_STORY_NAMES  comma-separated story-name substrings the test skips
//                                    (default "All Variants")
//      STORYDIFF_GRADLE_ARGS         extra Gradle arguments, split like a shell would
//      STORYDIFF_KEEP_APP            true: install over the app that is there, which keeps its data.
//                                    With any value, only the app's part of the device log is saved
//
// From --app-dir (the folder with gradlew) it runs:
//   ./gradlew :<module>:assemble<Variant> :<module>:assemble<Variant>AndroidTest [extra args]
// installs both APKs, and runs the test with
//   adb shell am instrument -w [-e class <test>] -e storydiffThemes <themes>
//     -e storydiffIgnoreStoryNames <names> <test package>/<runner>
// StoryCapture writes <safe(id)>__<theme>.png and manifest.json to files/storydiff in the app's
// internal storage, which is copied to <out> with `adb exec-out run-as` (the variant must be
// debuggable, as debug is). The Gradle and instrumentation output go to <out>/gradle.log and
// <out>/instrument.log, the device log to <out>/logcat.txt; the console gets a short summary.
//
// A commit without stories (no *.kt under --app-dir imports dev.storydiff) gets an empty manifest
// without building anything, so stories show up as added when the base commit predates them.

import path from 'node:path';

import * as Effect from 'effect/Effect';
import { FileSystem } from 'effect/FileSystem';

import { adbExecutable, androidSdk, variantApks } from '../../../packages/native-core/scripts/android.ts';
import {
  checkManifest,
  clearOutputs,
  findStoryImport,
  lastLines,
  parseThemes,
  progress,
  runLogged,
  shellQuote as quote,
  stringArg,
} from '../../../packages/native-core/scripts/capture-common.ts';
import { messageOf } from '../../../packages/native-core/scripts/errors.ts';
import { scriptArgs, splitArgs } from '../../../packages/native-core/scripts/lib.ts';
import { attempt, Failure, output, outputBytes, runMain } from '../../../packages/native-core/scripts/runtime.ts';

/** At most this many distinct error lines are echoed to the console (all are in the log). */
const MAX_ERROR_LINES = 25;
/** Where StoryCapture writes, relative to the app's data folder. */
const DEVICE_DIR = 'files/storydiff';

const USAGE = 'Usage: capture.ts --out <dir> [--app-dir .] [--module app] [--variant debug] [--test <class>] [--themes light,dark]';

const IMPORT_RE = /^[ \t]*import[ \t]+dev\.storydiff\b/m;
/** Build output, caches and dependencies, never the app's own sources. */
const SKIP_DIRS = new Set(['build', 'node_modules', 'Pods']);

/** The package name of an APK, from aapt2 in the newest build-tools. */
const packageName = Effect.fnUntraced(function* (apk: string) {
  const fs = yield* FileSystem;
  const sdk = androidSdk();
  const buildTools = sdk ? path.join(sdk, 'build-tools') : '';
  const all = buildTools ? yield* Effect.orElseSucceed(fs.readDirectory(buildTools), () => []) : [];
  // exists() fails for a path through a file, such as macOS's .DS_Store.
  const hasAapt2 = (v: string) => Effect.orElseSucceed(fs.exists(path.join(buildTools, v, 'aapt2')), () => false);
  const newest = (yield* Effect.filter(all, hasAapt2)).sort((a, b) => a.localeCompare(b, undefined, { numeric: true })).at(-1);
  if (!newest)
    return yield* new Failure({
      message: `No aapt2 in ${buildTools || '$ANDROID_HOME/build-tools'}: set ANDROID_HOME to an Android SDK with build-tools.`,
    });
  return (yield* output(path.join(buildTools, newest, 'aapt2'), ['dump', 'packagename', apk], { stderr: 'inherit' })).trim();
});

/** Fail with what went wrong and the end of the log that says why. */
const failWithLog = Effect.fnUntraced(function* (problems: string[], logFile: string) {
  const uploaded = process.env.GITHUB_ACTIONS ? ' (uploaded as the storydiff-android-logs-… artifact)' : '';
  return yield* new Failure({
    message: [...problems.map((p) => `✗ ${p}`), `${yield* lastLines(logFile, 30)}\n---`, `Full output: ${logFile}${uploaded}`].join('\n'),
  });
});

const capture = Effect.gen(function* () {
  const args = yield* scriptArgs(
    {
      out: { type: 'string' },
      'app-dir': { type: 'string' },
      module: { type: 'string' },
      variant: { type: 'string' },
      test: { type: 'string' },
      themes: { type: 'string' },
    },
    USAGE,
  );
  const str = (key: string): string => stringArg(args, key);
  const outArg = str('out');
  const appDir = path.resolve(str('app-dir') || '.');
  const module = (str('module') || 'app').replace(/^:/, '');
  const variant = str('variant') || 'debug';
  const test = str('test');
  const ignoreStoryNames = process.env.STORYDIFF_IGNORE_STORY_NAMES ?? 'All Variants';
  const platform = 'android';

  if (!outArg) return yield* new Failure({ message: USAGE });
  const themes = yield* attempt(() => parseThemes(str('themes')));
  if (!/^[A-Za-z][\w-]*(:[A-Za-z][\w-]*)*$/.test(module))
    return yield* new Failure({ message: `module "${module}" isn't a Gradle project path like app or feature:catalog.` });
  if (!/^[a-z][A-Za-z0-9]*$/.test(variant))
    return yield* new Failure({ message: `variant "${variant}" isn't a build variant name like debug or freeDebug.` });
  const extraArgs = yield* Effect.try({
    try: () => splitArgs(process.env.STORYDIFF_GRADLE_ARGS ?? ''),
    catch: (cause) => new Failure({ message: `Cannot read gradle-args (STORYDIFF_GRADLE_ARGS): ${messageOf(cause)}`, cause }),
  });

  const fs = yield* FileSystem;
  const outDir = path.resolve(outArg);
  yield* fs.makeDirectory(outDir, { recursive: true });
  const manifestPath = path.join(outDir, 'manifest.json');
  const gradleLog = path.join(outDir, 'gradle.log');
  const instrumentLog = path.join(outDir, 'instrument.log');
  const logcatFile = path.join(outDir, 'logcat.txt');
  // Drop the outputs of an earlier run into the same folder, so nothing stale gets validated or uploaded.
  yield* clearOutputs(outDir, ['manifest.json', 'gradle.log', 'instrument.log', 'logcat.txt']);

  // ---- Does this commit have stories? ----

  const storyFile = yield* findStoryImport(appDir, '.kt', IMPORT_RE, SKIP_DIRS);
  if (!storyFile) {
    console.log(
      `No Storydiff stories in this commit (no *.kt under ${path.relative(process.cwd(), appDir) || '.'} imports dev.storydiff); recording none.`,
    );
    return yield* fs.writeFileString(manifestPath, '[]');
  }
  const gradlew = path.join(appDir, process.platform === 'win32' ? 'gradlew.bat' : 'gradlew');
  if (!(yield* fs.exists(gradlew)))
    return yield* new Failure({
      message: `No Gradle wrapper (gradlew) in ${appDir} at this commit: set working-directory to the folder that has it (with the CLI: run it there).`,
    });

  // ---- Helpers ----

  const summary = yield* progress;
  const { say } = summary;

  const adbPath = yield* adbExecutable();
  const adb = (...a: string[]) => output(adbPath, a, { stderr: 'inherit' });

  // ---- Build the app and test APKs ----

  const cap = (s: string): string => s.charAt(0).toUpperCase() + s.slice(1);
  const tasks = [`:${module}:assemble${cap(variant)}`, `:${module}:assemble${cap(variant)}AndroidTest`];
  const gradleArgs = [...tasks, '--console=plain', ...extraArgs];
  console.log(`Stories found (e.g. ${path.relative(appDir, storyFile)}). Running, in ${path.relative(process.cwd(), appDir) || '.'}:`);
  console.log(`  ./gradlew ${gradleArgs.map(quote).join(' ')}`);
  console.log(`  full output: ${gradleLog}`);

  const gradleErrors = new Set<string>();
  let isInWhatWentWrong = false;
  const onGradleLine = (line: string): void => {
    if (isInWhatWentWrong) {
      if (line.startsWith('* ') || !line) {
        isInWhatWentWrong = false;
      } else {
        return say(`  ${line}`);
      }
    }
    if (line === '* What went wrong:') {
      isInWhatWentWrong = true;
      return say(line);
    }
    if (/^e: |^error: |FAILED$/.test(line)) {
      if (!gradleErrors.has(line) && gradleErrors.size < MAX_ERROR_LINES) say(`✗ ${line}`);
      gradleErrors.add(line);
      return;
    }
    if (/^BUILD (SUCCESSFUL|FAILED)/.test(line)) return say(line);
    if (/^> Task :.*:compile.*Kotlin/.test(line) && !line.includes('NO-SOURCE')) say(line.replace(/ (UP-TO-DATE|FROM-CACHE)$/, ' ($1)'));
  };
  const gradleCode = yield* runLogged(
    gradlew,
    gradleArgs,
    { cwd: appDir },
    { logFile: gradleLog, summary, onLine: onGradleLine, what: () => 'building' },
  );
  if (gradleCode !== 0) return yield* failWithLog([`Gradle failed (exit code ${gradleCode}).`], gradleLog);

  // ---- Find the APKs ----

  const apkRoot = path.join(appDir, ...module.split(':'), 'build', 'outputs', 'apk');
  const appApks = yield* variantApks(apkRoot, variant);
  const testApks = yield* variantApks(apkRoot, `${variant}AndroidTest`);
  const [testApk] = testApks;
  if (!testApk || testApks.length > 1) {
    return yield* new Failure({
      message: `Expected one test APK of ${variant} in ${apkRoot}, found ${testApks.length ? testApks.map((f) => path.basename(f)).join(', ') : 'none'}. Check the module and variant inputs.`,
    });
  }
  // A library module's test APK instruments itself: there's no app APK.
  if (appApks.length > 1)
    return yield* new Failure({
      message: `Found several APKs of ${variant} in ${apkRoot} (${appApks.map((f) => path.basename(f)).join(', ')}); ABI or density splits aren't supported.`,
    });

  const testPackage = yield* packageName(testApk);
  const appPackage = appApks[0] ? yield* packageName(appApks[0]) : null;

  // ---- Install and run the test ----

  say(
    `Installing ${[...appApks, ...testApks].map((f) => path.basename(f)).join(' and ')} on ${process.env.ANDROID_SERIAL || 'the device'}…`,
  );
  if (process.env.STORYDIFF_KEEP_APP !== 'true') {
    for (const pkg of [testPackage, appPackage]) {
      // A clean slate: no data or files from the other commit's run. Fails when it is not installed.
      if (pkg) yield* Effect.ignore(adb('uninstall', pkg));
    }
  }
  for (const apk of [...appApks, ...testApks]) {
    yield* Effect.mapError(
      output(adbPath, ['install', '-r', '-t', '-d', apk]),
      (cause) => new Failure({ message: `adb install ${path.basename(apk)} failed: ${(cause.stderr || cause.message).trim()}`, cause }),
    );
  }

  const [, , runner, targetPackage] =
    (yield* adb('shell', 'pm', 'list', 'instrumentation'))
      .split('\n')
      .map((l) => l.trim().match(/^instrumentation:([^/\s]+)\/(\S+) \(target=([^)]+)\)$/))
      .find((m) => m?.[1] === testPackage) ?? [];
  if (!runner || !targetPackage)
    return yield* new Failure({
      message: `${testPackage} has no instrumentation after installing it. Set testInstrumentationRunner in the module's defaultConfig.`,
    });

  // Images of the other commit's run must not pass for this one's, should the test end before it writes any.
  yield* Effect.ignore(adb('shell', 'run-as', targetPackage, 'rm', '-rf', DEVICE_DIR));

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
    `${testPackage}/${runner}`,
  ];
  // adb shell joins its arguments and the device's shell splits them again: quote each one.
  const deviceCommand = instrumentArgs.map((a) => `'${a.replaceAll("'", `'\\''`)}'`).join(' ');
  // The CLI sets it, true or false, and its device can be somebody's own: of its log only the app's part is saved, and nothing is cleared.
  const since = process.env.STORYDIFF_KEEP_APP ? (yield* adb('shell', 'date', '+%s')).trim() : '';
  if (!since) yield* Effect.ignore(adb('logcat', '-c')); // some devices don't allow clearing the log
  say(`Running: adb shell ${instrumentArgs.map(quote).join(' ')}`);
  say(`  full output: ${instrumentLog}`);
  let isInstrumentOk = false;
  let isInFailure = false;
  const onTestLine = (line: string): void => {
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
  const instrumentCode = yield* runLogged(
    adbPath,
    ['shell', deviceCommand],
    { cwd: appDir },
    { logFile: instrumentLog, summary, onLine: onTestLine, what: () => 'running the test' },
  ).pipe(Effect.onInterrupt(() => Effect.ignore(adb('shell', 'am', 'force-stop', targetPackage)))); // or the test goes on in the device
  // The device's log is a nice-to-have.
  yield* Effect.ignore(
    Effect.gen(function* () {
      const ofApp = since ? ['-T', `${since}.0`, `--uid=${(yield* adb('shell', 'run-as', targetPackage, 'id', '-u')).trim()}`] : [];
      yield* fs.writeFile(logcatFile, yield* outputBytes(adbPath, ['logcat', '-d', ...ofApp], { stderr: 'inherit' }));
    }),
  );

  // ---- Copy what the test wrote ----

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

  // ---- Check what the test wrote ----

  const problems: string[] = [];
  if (instrumentCode !== 0 || !isInstrumentOk) {
    problems.push(
      `The instrumented test failed${instrumentCode !== 0 ? ` (adb exit code ${instrumentCode})` : ''}. See ${instrumentLog} and ${logcatFile}.`,
    );
  }

  yield* checkManifest(
    {
      outDir,
      platform,
      themes,
      missingHint: `. Check that ${test || `the ${module} module's instrumented tests`} include a test that calls StoryCapture.run().`,
      noStoriesWarning: `The test found no stories, although ${path.relative(appDir, storyFile)} imports dev.storydiff. Add the collections to the StoryCatalog.`,
    },
    problems,
  );

  if (problems.length) return yield* failWithLog([...problems, 'Capture failed.'], instrumentLog);
});

runMain(capture);
