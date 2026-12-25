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

import { adbExecutable } from '../../../packages/native-core/scripts/android.ts';
import {
  checkManifest,
  clearOutputs,
  findStoryImport,
  lastLines,
  parseThemes,
  progress,
  stopWithParent,
} from '../../../packages/native-core/scripts/capture-common.ts';
import { messageOf } from '../../../packages/native-core/scripts/errors.ts';
import { scriptArgs, splitArgs } from '../../../packages/native-core/scripts/lib.ts';
import { attempt, Failure, runMain } from '../../../packages/native-core/scripts/runtime.ts';
import { buildApks, findApks } from './apks.ts';
import { copyScreenshots, installApks, runTest, testRunner } from './instrument.ts';

const USAGE = 'Usage: capture.ts --out <dir> [--app-dir .] [--module app] [--variant debug] [--test <class>] [--themes light,dark]';

const IMPORT_RE = /^[ \t]*import[ \t]+dev\.storydiff\b/m;
/** Build output, caches and dependencies, never the app's own sources. */
const SKIP_DIRS = new Set(['build', 'node_modules', 'Pods']);

/** Fail with what went wrong and the end of the log that says why. */
const failWithLog = Effect.fnUntraced(function* (problems: string[], logFile: string) {
  const uploaded = process.env.GITHUB_ACTIONS ? ' (uploaded as the storydiff-android-logs-… artifact)' : '';
  return yield* new Failure({
    message: [...problems.map((p) => `✗ ${p}`), `${yield* lastLines(logFile, 30)}\n---`, `Full output: ${logFile}${uploaded}`].join('\n'),
  });
});

/** The arguments and the environment, checked. */
const readArgs = Effect.gen(function* () {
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
  const str = (key: keyof typeof args): string => args[key]?.trim() ?? '';
  const outArg = str('out');
  const appDir = path.resolve(str('app-dir') || '.');
  const module = (str('module') || 'app').replace(/^:/, '');
  const variant = str('variant') || 'debug';
  const test = str('test');
  const ignoreStoryNames = process.env.STORYDIFF_IGNORE_STORY_NAMES ?? 'All Variants';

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
  return { outDir: path.resolve(outArg), appDir, module, variant, test, ignoreStoryNames, themes, extraArgs };
});

const capture = Effect.gen(function* () {
  const { outDir, appDir, module, variant, test, ignoreStoryNames, themes, extraArgs } = yield* readArgs;
  const fs = yield* FileSystem;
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

  const summary = yield* progress;
  const adbPath = yield* adbExecutable();

  // ---- Build the app and test APKs ----

  console.log(`Stories found (e.g. ${path.relative(appDir, storyFile)}). Running, in ${path.relative(process.cwd(), appDir) || '.'}:`);
  const gradleCode = yield* buildApks({ gradlew, appDir, module, variant, extraArgs, logFile: gradleLog, summary });
  if (gradleCode !== 0) return yield* failWithLog([`Gradle failed (exit code ${gradleCode}).`], gradleLog);

  // ---- Find the APKs ----

  const { apks, appPackage, testPackage } = yield* findApks(appDir, module, variant);

  // ---- Install and run the test, and copy what it wrote ----

  yield* installApks(adbPath, apks, [testPackage, appPackage], summary.say);
  const { runner, targetPackage } = yield* testRunner(adbPath, testPackage);
  const { exitCode, isOk } = yield* runTest({
    adbPath,
    appDir,
    runner,
    targetPackage,
    test,
    themes,
    ignoreStoryNames,
    logFile: instrumentLog,
    logcatFile,
    summary,
  });
  yield* copyScreenshots(adbPath, targetPackage, outDir);

  // ---- Check what the test wrote ----

  const problems: string[] = [];
  if (exitCode !== 0 || !isOk) {
    problems.push(
      `The instrumented test failed${exitCode !== 0 ? ` (adb exit code ${exitCode})` : ''}. See ${instrumentLog} and ${logcatFile}.`,
    );
  }

  yield* checkManifest(
    {
      outDir,
      platform: 'android',
      themes,
      missingHint: `. Check that ${test || `the ${module} module's instrumented tests`} include a test that calls StoryCapture.run().`,
      noStoriesWarning: `The test found no stories, although ${path.relative(appDir, storyFile)} imports dev.storydiff. Add the collections to the StoryCatalog.`,
    },
    problems,
  );

  if (problems.length) return yield* failWithLog([...problems, 'Capture failed.'], instrumentLog);
});

stopWithParent();
runMain(capture);
