/* oxlint-disable typescript/no-unsafe-type-assertion */
// Run the Storydiff XCTest for the checked-out commit and check the screenshots it wrote.
//
//   node capture.ts --device-id <udid> --out <dir> --scheme <scheme>
//                    [--app-dir .] [--project App.xcodeproj | --workspace App.xcworkspace]
//                    [--test AppTests/StorydiffTests] [--themes light,dark]
//
// Env: STORYDIFF_IGNORE_STORY_NAMES  comma-separated story-name substrings the test skips
//                                    (default "All Variants")
//      STORYDIFF_XCODEBUILD_ARGS     extra xcodebuild arguments, split like a shell would
//      STORYDIFF_DERIVED_DATA        -derivedDataPath (default $RUNNER_TEMP/storydiff-ios/DerivedData).
//                                    Head and base share it, so the base build is incremental.
//
// From --app-dir it runs:
//   TEST_RUNNER_STORYDIFF_OUTPUT_DIR=<out> TEST_RUNNER_STORYDIFF_THEMES=<themes>
//   TEST_RUNNER_STORYDIFF_IGNORE_STORY_NAMES=<names> xcodebuild test -project|-workspace …
//     -scheme <scheme> -destination 'platform=iOS Simulator,id=<udid>' [-only-testing:<test>]
//     -derivedDataPath <dir> -resultBundlePath <out>/result.xcresult [extra args]
// xcodebuild strips TEST_RUNNER_, so the test sees STORYDIFF_OUTPUT_DIR and the rest. The test
// writes <out>/<safe(id)>__<theme>.png and <out>/manifest.json. The full xcodebuild output goes
// to <out>/xcodebuild.log; the console only gets a short summary.
//
// A commit without stories (no *.swift under --app-dir imports Storydiff) gets an empty manifest
// without building anything, so stories show up as added when the base commit predates them.

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { stripVTControlCharacters } from 'node:util';

import * as Effect from 'effect/Effect';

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

/** Print a "still running" line when the console has been quiet this long. */
const HEARTBEAT_MS = 120_000;
/** At most this many distinct error lines are echoed to the console (all are in the log). */
const MAX_ERROR_LINES = 25;

const USAGE =
  'Usage: capture.ts --device-id <udid> --out <dir> --scheme <scheme> [--app-dir .] [--project <p> | --workspace <w>] [--test <Target/Class>] [--themes light,dark]';
const args = Effect.runSync(
  scriptArgs(
    {
      'device-id': { type: 'string' },
      out: { type: 'string' },
      scheme: { type: 'string' },
      'app-dir': { type: 'string' },
      project: { type: 'string' },
      workspace: { type: 'string' },
      test: { type: 'string' },
      themes: { type: 'string' },
    },
    USAGE,
  ),
);
const str = (key: string): string => stringArg(args, key);
const deviceId = str('device-id');
const outArg = str('out');
const scheme = str('scheme');
const appDir = path.resolve(str('app-dir') || '.');
const project = str('project');
const workspace = str('workspace');
const test = str('test');
const ignoreStoryNames = process.env.STORYDIFF_IGNORE_STORY_NAMES ?? 'All Variants';
const derivedData = path.resolve(
  process.env.STORYDIFF_DERIVED_DATA || path.join(process.env.RUNNER_TEMP || os.tmpdir(), 'storydiff-ios', 'DerivedData'),
);
const platform = 'ios';

function fail(message: string): never {
  console.error(message);
  process.exit(1);
}

if (!deviceId || !outArg || !scheme) {
  fail(USAGE);
}
let themes: string[];
try {
  themes = parseThemes(str('themes'));
} catch (e) {
  fail((e as Error).message);
}
if (project && workspace) fail('Set either the project or the workspace, not both.');
let extraArgs: string[];
try {
  extraArgs = splitArgs(process.env.STORYDIFF_XCODEBUILD_ARGS ?? '');
} catch (e) {
  fail(`Cannot read xcodebuild-args: ${(e as Error).message}`);
}

const outDir = path.resolve(outArg);
ensureDir(outDir);
const manifestPath = path.join(outDir, 'manifest.json');
const logFile = path.join(outDir, 'xcodebuild.log');
const resultBundle = path.join(outDir, 'result.xcresult');
// Drop the outputs of an earlier run into the same folder, so nothing stale gets validated or uploaded.
clearOutputs(outDir, ['manifest.json', 'xcodebuild.log', 'result.xcresult']);

// ---- Does this commit have stories? ----

/** `import Storydiff`, also with attributes (@testable, @preconcurrency) or an access level. */
const IMPORT_RE =
  /^[ \t]*(?:@\w+(?:\([^)\n]*\))?[ \t]+)*(?:(?:public|package|internal|fileprivate|private)[ \t]+)?import[ \t]+(?:(?:typealias|struct|class|enum|protocol|let|var|func)[ \t]+)?Storydiff\b/m;
/** Build output and dependencies, never the app's own sources. */
const SKIP_DIRS = new Set(['DerivedData', 'node_modules', 'Pods', 'Carthage']);

const storyFile = findStoryImport(appDir, '.swift', IMPORT_RE, SKIP_DIRS);
if (!storyFile) {
  console.log(
    `No Storydiff stories in this commit (no *.swift under ${path.relative(process.cwd(), appDir) || '.'} imports Storydiff); recording none.`,
  );
  fs.writeFileSync(manifestPath, '[]');
  process.exit(0);
}

// ---- Which project or workspace? ----

/** -project/-workspace arguments: the input, else the only workspace, else the only project. */
function containerArgs(): string[] {
  const given = workspace || project;
  if (given) {
    if (!fs.existsSync(path.join(appDir, given))) fail(`${given} doesn't exist in ${appDir} at this commit.`);
    return [workspace ? '-workspace' : '-project', given];
  }
  const entries = fs.readdirSync(appDir);
  for (const [ext, flag, input] of [
    ['.xcworkspace', '-workspace', 'workspace'],
    ['.xcodeproj', '-project', 'project'],
  ]) {
    const found = entries.filter((e) => e.endsWith(ext));
    if (found.length === 1) return [flag, found[0]];
    if (found.length > 1) fail(`Found several ${ext} in ${appDir} (${found.join(', ')}): set the ${input} input.`);
  }
  fail(`No .xcworkspace or .xcodeproj in ${appDir}: set working-directory, or the project or workspace input.`);
}

const xcodebuildArgs = [
  'test',
  ...containerArgs(),
  '-scheme',
  scheme,
  '-destination',
  `platform=iOS Simulator,id=${deviceId}`,
  ...(test ? [`-only-testing:${test}`] : []),
  '-derivedDataPath',
  derivedData,
  '-resultBundlePath',
  resultBundle,
  // Parallel testing would run the test on clones of the simulator instead of the prepared one.
  '-parallel-testing-enabled',
  'NO',
  ...extraArgs,
];
const testEnv = {
  TEST_RUNNER_STORYDIFF_OUTPUT_DIR: outDir,
  TEST_RUNNER_STORYDIFF_THEMES: themes.join(','),
  TEST_RUNNER_STORYDIFF_IGNORE_STORY_NAMES: ignoreStoryNames,
};

// ---- Run xcodebuild, with the full output in the log and a summary on the console ----

console.log(`Stories found (e.g. ${path.relative(appDir, storyFile)}). Running, in ${path.relative(process.cwd(), appDir) || '.'}:`);
console.log(
  `  ${Object.entries(testEnv)
    .map(([k, v]) => `${k}=${quote(v)}`)
    .join(' ')} \\`,
);
console.log(`  xcodebuild ${xcodebuildArgs.map(quote).join(' ')}`);
console.log(`  full output: ${logFile}`);

const { say, quietFor } = progress();

let phase = 'starting xcodebuild';
const phasesSeen = new Set<string>();
const enter = (name: string, message: string): void => {
  phase = name;
  if (!phasesSeen.has(name)) {
    phasesSeen.add(name);
    say(message);
  }
};
const errorLines = new Set<string>();
let isInFailureList = false;
let lineCount = 0;

function onLine(raw: string): void {
  lineCount++;
  const line = stripVTControlCharacters(raw).trimEnd();
  // "Testing failed:" / "Failing tests:" are followed by indented details.
  if (isInFailureList) {
    if (/^\s+\S/.test(line)) return say(`  ${line.trim()}`);
    isInFailureList = false;
  }
  if (/^(Testing failed|Failing tests):$/.test(line)) {
    isInFailureList = true;
    return say(line);
  }
  if (/(^|\s)(fatal error|error):\s/.test(line)) {
    if (!errorLines.has(line) && errorLines.size < MAX_ERROR_LINES) say(`✗ ${line.trim()}`);
    errorLines.add(line);
    return;
  }
  if (/^\*\* .+ \*\*$/.test(line)) return say(line); // ** TEST SUCCEEDED ** and friends
  if (/^Test [Cc]ase '.+' (passed|failed|skipped)/.test(line)) return say(line);
  if (/^\[?storydiff\b/i.test(line)) return say(line); // the test's own progress, if it prints any
  if (/Resolve Package Graph|^Fetching from |^Resolved source packages/.test(line))
    return enter('resolving packages', 'Resolving Swift packages…');
  if (/^(SwiftCompile|CompileSwift|SwiftDriver|SwiftEmitModule|CompileC|CompileAssetCatalog|Ld|ProcessInfoPlistFile)\s/.test(line)) {
    return enter('building', 'Building…');
  }
  if (/^Testing started|^Test Suite '.+' started/.test(line)) return enter('testing', 'Running the test…');
}

const log = fs.createWriteStream(logFile);
const child = spawn('xcodebuild', xcodebuildArgs, {
  cwd: appDir,
  env: { ...process.env, NSUnbufferedIO: 'YES', ...testEnv },
  stdio: ['ignore', 'pipe', 'pipe'],
});
for (const stream of [child.stdout, child.stderr]) {
  stream.on('data', (chunk: Buffer) => log.write(chunk));
  readline.createInterface({ input: stream, crlfDelay: Infinity }).on('line', onLine);
}
const heartbeat = setInterval(() => {
  if (quietFor() >= HEARTBEAT_MS) say(`still ${phase}… (${lineCount} lines of output so far)`);
}, 10_000);
const exitCode = await new Promise<number>((resolve) => {
  child.once('error', (e) => {
    console.error(`Cannot run xcodebuild (${e.message}). Capture needs macOS with Xcode.`);
    resolve(127);
  });
  child.once('close', (code, signal) => resolve(code ?? (signal ? 128 : 1)));
});
clearInterval(heartbeat);
await new Promise<void>((resolve) => log.end(resolve));
say(`xcodebuild exited with code ${exitCode}`);

// ---- Check what the test wrote ----

const problems: string[] = [];
if (exitCode !== 0) problems.push(`xcodebuild test failed (exit code ${exitCode}).`);
checkManifest(
  {
    outDir,
    platform,
    themes,
    missingHint: ` to ${outDir}. Check that ${test ? `-only-testing:${test}` : `the ${scheme} scheme`} runs a test that calls StoryCapture.run().`,
    noStoriesWarning: `The test found no stories, although ${path.relative(appDir, storyFile)} imports Storydiff.`,
  },
  problems,
);

if (problems.length) {
  for (const p of problems) console.error(`✗ ${p}`);
  const tail = fs.readFileSync(logFile, 'utf8').split('\n').slice(-30).join('\n');
  console.error(`--- last lines of ${logFile} ---\n${tail}\n---`);
  console.error(
    `Full xcodebuild output: ${logFile}${process.env.GITHUB_ACTIONS ? ' (uploaded with the result bundle as the storydiff-ios-logs-… artifact)' : ''}`,
  );
  process.exit(1);
}
