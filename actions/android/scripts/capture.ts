/* oxlint-disable typescript/no-unsafe-type-assertion */
// Run the Storydiff instrumented test for the checked-out commit and check the screenshots it wrote.
//
//   node capture.ts --out <dir> [--app-dir .] [--module app] [--variant debug]
//                    [--test com.example.StorydiffTest] [--themes light,dark]
//
// Env: ANDROID_SERIAL                adb device to use (needed when several are connected)
//      STORYDIFF_IGNORE_STORY_NAMES  comma-separated story-name substrings the test skips
//                                    (default "All Variants")
//      STORYDIFF_GRADLE_ARGS         extra Gradle arguments, split like a shell would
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

import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { stripVTControlCharacters } from 'node:util';

import * as Effect from 'effect/Effect';

import { adbExecutable, androidSdk, variantApks } from '../../../packages/native-core/scripts/android.ts';
import {
  checkManifest,
  clearOutputs,
  findStoryImport,
  parseThemes,
  progress,
  shellQuote as quote,
  stringArg,
} from '../../../packages/native-core/scripts/capture-common.ts';
import { ensureDir, scriptArgs, splitArgs } from '../../../packages/native-core/scripts/lib.ts';
import { nodeServices } from '../../../packages/native-core/scripts/runtime.ts';

/** Print a "still running" line when the console has been quiet this long. */
const HEARTBEAT_MS = 120_000;
/** At most this many distinct error lines are echoed to the console (all are in the log). */
const MAX_ERROR_LINES = 25;
/** Where StoryCapture writes, relative to the app's data folder. */
const DEVICE_DIR = 'files/storydiff';

const USAGE = 'Usage: capture.ts --out <dir> [--app-dir .] [--module app] [--variant debug] [--test <class>] [--themes light,dark]';
const args = Effect.runSync(
  scriptArgs(
    {
      out: { type: 'string' },
      'app-dir': { type: 'string' },
      module: { type: 'string' },
      variant: { type: 'string' },
      test: { type: 'string' },
      themes: { type: 'string' },
    },
    USAGE,
  ),
);
const str = (key: string): string => stringArg(args, key);
const outArg = str('out');
const appDir = path.resolve(str('app-dir') || '.');
const module = (str('module') || 'app').replace(/^:/, '');
const variant = str('variant') || 'debug';
const test = str('test');
const ignoreStoryNames = process.env.STORYDIFF_IGNORE_STORY_NAMES ?? 'All Variants';
const platform = 'android';

function fail(message: string): never {
  console.error(message);
  process.exit(1);
}

if (!outArg) {
  fail(USAGE);
}
let themes: string[];
try {
  themes = parseThemes(str('themes'));
} catch (e) {
  fail((e as Error).message);
}
if (!/^[A-Za-z][\w-]*(:[A-Za-z][\w-]*)*$/.test(module)) fail(`module "${module}" isn't a Gradle project path like app or feature:catalog.`);
if (!/^[a-z][A-Za-z0-9]*$/.test(variant)) fail(`variant "${variant}" isn't a build variant name like debug or freeDebug.`);
let extraArgs: string[];
try {
  extraArgs = splitArgs(process.env.STORYDIFF_GRADLE_ARGS ?? '');
} catch (e) {
  fail(`Cannot read gradle-args: ${(e as Error).message}`);
}

const outDir = path.resolve(outArg);
ensureDir(outDir);
const manifestPath = path.join(outDir, 'manifest.json');
const gradleLog = path.join(outDir, 'gradle.log');
const instrumentLog = path.join(outDir, 'instrument.log');
const logcatFile = path.join(outDir, 'logcat.txt');
// Drop the outputs of an earlier run into the same folder, so nothing stale gets validated or uploaded.
await Effect.runPromise(
  Effect.provide(clearOutputs(outDir, ['manifest.json', 'gradle.log', 'instrument.log', 'logcat.txt']), nodeServices),
);

// ---- Does this commit have stories? ----

const IMPORT_RE = /^[ \t]*import[ \t]+dev\.storydiff\b/m;
/** Build output, caches and dependencies, never the app's own sources. */
const SKIP_DIRS = new Set(['build', 'node_modules', 'Pods']);

const storyFile = await Effect.runPromise(Effect.provide(findStoryImport(appDir, '.kt', IMPORT_RE, SKIP_DIRS), nodeServices));
if (!storyFile) {
  console.log(
    `No Storydiff stories in this commit (no *.kt under ${path.relative(process.cwd(), appDir) || '.'} imports dev.storydiff); recording none.`,
  );
  fs.writeFileSync(manifestPath, '[]');
  process.exit(0);
}
const gradlew = path.join(appDir, process.platform === 'win32' ? 'gradlew.bat' : 'gradlew');
if (!fs.existsSync(gradlew))
  fail(`No Gradle wrapper (gradlew) in ${appDir} at this commit: set working-directory to the folder that has it.`);

// ---- Helpers ----

const { say, quietFor } = Effect.runSync(progress);

const sdk = androidSdk();
const adbPath = await Effect.runPromise(Effect.provide(adbExecutable(), nodeServices));
const adb = (...a: string[]): string => execFileSync(adbPath, a, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
const adbBuffer = (...a: string[]): Buffer => execFileSync(adbPath, a, { maxBuffer: 256 * 1024 * 1024 });

/**
 * Run a command with its output in `logFile` and a summary on the console: `onLine` decides
 * which lines to echo. Resolves to the exit code.
 */
async function run(
  command: string,
  argv: string[],
  cwd: string,
  logFile: string,
  onLine: (line: string) => void,
  what: string,
): Promise<number> {
  const log = fs.createWriteStream(logFile);
  const child = spawn(command, argv, { cwd, env: process.env, stdio: ['ignore', 'pipe', 'pipe'] });
  let lineCount = 0;
  for (const stream of [child.stdout, child.stderr]) {
    stream.on('data', (chunk: Buffer) => log.write(chunk));
    readline.createInterface({ input: stream, crlfDelay: Infinity }).on('line', (raw) => {
      lineCount++;
      onLine(stripVTControlCharacters(raw).replace(/\r$/, '').trimEnd());
    });
  }
  const heartbeat = setInterval(() => {
    if (quietFor() >= HEARTBEAT_MS) say(`still ${what}… (${lineCount} lines of output so far)`);
  }, 10_000);
  const code = await new Promise<number>((resolve) => {
    child.once('error', (e) => {
      console.error(`Cannot run ${command} (${e.message}).`);
      resolve(127);
    });
    child.once('close', (c, signal) => resolve(c ?? (signal ? 128 : 1)));
  });
  clearInterval(heartbeat);
  await new Promise<void>((resolve) => log.end(resolve));
  return code;
}

function tail(file: string, lines = 30): string {
  try {
    return fs.readFileSync(file, 'utf8').split('\n').slice(-lines).join('\n');
  } catch {
    return '';
  }
}

function failWithLog(message: string, logFile: string): never {
  console.error(`✗ ${message}`);
  console.error(`--- last lines of ${logFile} ---\n${tail(logFile)}\n---`);
  console.error(`Full output: ${logFile}${process.env.GITHUB_ACTIONS ? ' (uploaded as the storydiff-android-logs-… artifact)' : ''}`);
  process.exit(1);
}

// ---- Build the app and test APKs ----

const cap = (s: string): string => s.charAt(0).toUpperCase() + s.slice(1);
const tasks = [`:${module}:assemble${cap(variant)}`, `:${module}:assemble${cap(variant)}AndroidTest`];
const gradleArgs = [...tasks, '--console=plain', ...extraArgs];
console.log(`Stories found (e.g. ${path.relative(appDir, storyFile)}). Running, in ${path.relative(process.cwd(), appDir) || '.'}:`);
console.log(`  ./gradlew ${gradleArgs.map(quote).join(' ')}`);
console.log(`  full output: ${gradleLog}`);

const gradleErrors = new Set<string>();
let isInWhatWentWrong = false;
const gradleCode = await run(
  gradlew,
  gradleArgs,
  appDir,
  gradleLog,
  (line) => {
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
  },
  'building',
);
if (gradleCode !== 0) failWithLog(`Gradle failed (exit code ${gradleCode}).`, gradleLog);

// ---- Find the APKs ----

const apkRoot = path.join(appDir, ...module.split(':'), 'build', 'outputs', 'apk');
const appApks = await Effect.runPromise(Effect.provide(variantApks(apkRoot, variant), nodeServices));
const testApks = await Effect.runPromise(Effect.provide(variantApks(apkRoot, `${variant}AndroidTest`), nodeServices));
if (testApks.length !== 1) {
  fail(
    `Expected one test APK of ${variant} in ${apkRoot}, found ${testApks.length ? testApks.map((f) => path.basename(f)).join(', ') : 'none'}. Check the module and variant inputs.`,
  );
}
// A library module's test APK instruments itself: there's no app APK.
if (appApks.length > 1)
  fail(
    `Found several APKs of ${variant} in ${apkRoot} (${appApks.map((f) => path.basename(f)).join(', ')}); ABI or density splits aren't supported.`,
  );

/** The package name of an APK, from aapt2 in the newest build-tools. */
function packageName(apk: string): string {
  const buildTools = sdk ? path.join(sdk, 'build-tools') : '';
  const versions =
    buildTools && fs.existsSync(buildTools)
      ? fs
          .readdirSync(buildTools)
          .filter((v) => fs.existsSync(path.join(buildTools, v, 'aapt2')))
          .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }))
      : [];
  if (!versions.length)
    fail(`No aapt2 in ${buildTools || '$ANDROID_HOME/build-tools'}: set ANDROID_HOME to an Android SDK with build-tools.`);
  return execFileSync(path.join(buildTools, versions.at(-1)!, 'aapt2'), ['dump', 'packagename', apk], { encoding: 'utf8' }).trim();
}
const testPackage = packageName(testApks[0]);
const appPackage = appApks.length ? packageName(appApks[0]) : null;

// ---- Install and run the test ----

say(`Installing ${[...appApks, ...testApks].map((f) => path.basename(f)).join(' and ')} on ${process.env.ANDROID_SERIAL || 'the device'}…`);
for (const pkg of [testPackage, appPackage]) {
  if (!pkg) continue;
  try {
    adb('uninstall', pkg); // a clean slate: no data or files from the other commit's run
  } catch {
    // not installed
  }
}
for (const apk of [...appApks, ...testApks]) {
  try {
    adb('install', '-r', '-t', '-d', apk);
  } catch (e) {
    fail(`adb install ${path.basename(apk)} failed: ${((e as { stderr?: string }).stderr || (e as Error).message).trim()}`);
  }
}

const instrumentation = adb('shell', 'pm', 'list', 'instrumentation')
  .split('\n')
  .map((l) => l.trim().match(/^instrumentation:([^/\s]+)\/(\S+) \(target=([^)]+)\)$/))
  .find((m) => m?.[1] === testPackage);
if (!instrumentation)
  fail(`${testPackage} has no instrumentation after installing it. Set testInstrumentationRunner in the module's defaultConfig.`);
const [, , runner, targetPackage] = instrumentation;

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
try {
  adb('logcat', '-c');
} catch {
  // some devices don't allow clearing the log
}
say(`Running: adb shell ${instrumentArgs.map(quote).join(' ')}`);
say(`  full output: ${instrumentLog}`);
let isInstrumentOk = false;
let isInFailure = false;
const instrumentCode = await run(
  adbPath,
  ['shell', deviceCommand],
  appDir,
  instrumentLog,
  (line) => {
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
  },
  'running the test',
);
try {
  fs.writeFileSync(logcatFile, adbBuffer('logcat', '-d'));
} catch {
  // the log is a nice-to-have
}

// ---- Copy what the test wrote ----

let files: string[] = [];
try {
  files = adb('shell', 'run-as', targetPackage, 'ls', DEVICE_DIR)
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
    .filter((f) => f === 'manifest.json' || f.endsWith('.png'));
} catch (e) {
  const reason = ((e as { stdout?: string; stderr?: string }).stdout || (e as { stderr?: string }).stderr || '').trim();
  console.error(
    `Couldn't list ${DEVICE_DIR} of ${targetPackage}${reason ? ` (${reason})` : ''}. run-as needs a debuggable variant, like debug.`,
  );
}
for (const f of files) {
  if (!/^[\w.-]+$/.test(f)) continue;
  fs.writeFileSync(path.join(outDir, f), adbBuffer('exec-out', 'run-as', targetPackage, 'cat', `${DEVICE_DIR}/${f}`));
}

// ---- Check what the test wrote ----

const problems: string[] = [];
if (instrumentCode !== 0 || !isInstrumentOk) {
  problems.push(
    `The instrumented test failed${instrumentCode !== 0 ? ` (adb exit code ${instrumentCode})` : ''}. See ${instrumentLog} and ${logcatFile}.`,
  );
}

await Effect.runPromise(
  Effect.provide(
    checkManifest(
      {
        outDir,
        platform,
        themes,
        missingHint: `. Check that ${test || `the ${module} module's instrumented tests`} include a test that calls StoryCapture.run().`,
        noStoriesWarning: `The test found no stories, although ${path.relative(appDir, storyFile)} imports dev.storydiff. Add the collections to the StoryCatalog.`,
      },
      problems,
    ),
    nodeServices,
  ),
);

if (problems.length) {
  for (const p of problems) console.error(`✗ ${p}`);
  failWithLog('Capture failed.', instrumentLog);
}
