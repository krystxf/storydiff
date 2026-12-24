// The APKs of the app and of its test: building them with the app's own Gradle, and finding them in
// the module's build folder.

import path from 'node:path';

import * as Effect from 'effect/Effect';
import { FileSystem } from 'effect/FileSystem';

import { androidSdk, variantApks } from '../../../packages/native-core/scripts/android.ts';
import { runLogged, shellQuote as quote, type Progress } from '../../../packages/native-core/scripts/capture-common.ts';
import { Failure, output } from '../../../packages/native-core/scripts/runtime.ts';

/** At most this many distinct error lines are echoed to the console (all are in the log). */
const MAX_ERROR_LINES = 25;

/** Says what of Gradle's output is worth it, line by line. */
const gradleSummary = (say: Progress['say']) => {
  const gradleErrors = new Set<string>();
  let isInWhatWentWrong = false;
  return (line: string): void => {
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
};

type Build = {
  gradlew: string;
  appDir: string;
  module: string;
  variant: string;
  extraArgs: string[];
  logFile: string;
  summary: Progress;
};

/** Build the APKs. Gives Gradle's exit code. */
export const buildApks = Effect.fnUntraced(function* ({ gradlew, appDir, module, variant, extraArgs, logFile, summary }: Build) {
  const cap = (s: string): string => s.charAt(0).toUpperCase() + s.slice(1);
  const tasks = [`:${module}:assemble${cap(variant)}`, `:${module}:assemble${cap(variant)}AndroidTest`];
  const gradleArgs = [...tasks, '--console=plain', ...extraArgs];
  console.log(`  ./gradlew ${gradleArgs.map(quote).join(' ')}`);
  console.log(`  full output: ${logFile}`);
  return yield* runLogged(
    gradlew,
    gradleArgs,
    { cwd: appDir },
    { logFile, summary, onLine: gradleSummary(summary.say), what: () => 'building' },
  );
});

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

/** The APKs that were built, with the names of their packages. */
export const findApks = Effect.fnUntraced(function* (appDir: string, module: string, variant: string) {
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
  return { apks: [...appApks, testApk], appPackage, testPackage };
});
