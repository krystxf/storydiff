// Run the Storydiff XCTest for the checked-out commit and check the screenshots it wrote.
//
//   node capture.ts --device-id <udid> --out <dir> [--scheme <scheme>]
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

import os from 'node:os';
import path from 'node:path';

import * as Effect from 'effect/Effect';
import { FileSystem } from 'effect/FileSystem';

import {
  checkManifest,
  clearOutputs,
  findStoryImport,
  lastLines,
  parseThemes,
  stopWithParent,
} from '../../../packages/native-core/scripts/capture-common.ts';
import { messageOf } from '../../../packages/native-core/scripts/errors.ts';
import { scriptArgs, splitArgs } from '../../../packages/native-core/scripts/lib.ts';
import { attempt, Failure, runMain } from '../../../packages/native-core/scripts/runtime.ts';
import { containerArgs, runXcodebuild } from './xcodebuild.ts';

const USAGE =
  'Usage: capture.ts --device-id <udid> --out <dir> [--scheme <scheme>] [--app-dir .] [--project <p> | --workspace <w>] [--test <Target/Class>] [--themes light,dark]';

/** `import Storydiff`, also with attributes (@testable, @preconcurrency) or an access level. */
const IMPORT_RE =
  /^[ \t]*(?:@\w+(?:\([^)\n]*\))?[ \t]+)*(?:(?:public|package|internal|fileprivate|private)[ \t]+)?import[ \t]+(?:(?:typealias|struct|class|enum|protocol|let|var|func)[ \t]+)?Storydiff\b/m;
/** Build output and dependencies, never the app's own sources. */
const SKIP_DIRS = new Set(['DerivedData', 'SourcePackages', 'node_modules', 'Pods', 'Carthage']);

/** The arguments and the environment, checked. */
const readArgs = Effect.gen(function* () {
  const args = yield* scriptArgs(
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
  );
  const str = (key: keyof typeof args): string => args[key]?.trim() ?? '';
  const deviceId = str('device-id');
  const outArg = str('out');
  const appDir = path.resolve(str('app-dir') || '.');
  const project = str('project');
  const workspace = str('workspace');
  const test = str('test');
  const ignoreStoryNames = process.env.STORYDIFF_IGNORE_STORY_NAMES ?? 'All Variants';
  const derivedData = path.resolve(
    process.env.STORYDIFF_DERIVED_DATA || path.join(process.env.RUNNER_TEMP || os.tmpdir(), 'storydiff-ios', 'DerivedData'),
  );

  if (!deviceId || !outArg) return yield* new Failure({ message: USAGE });
  const themes = yield* attempt(() => parseThemes(str('themes')));
  if (project && workspace) return yield* new Failure({ message: 'Set either the project or the workspace, not both.' });
  const extraArgs = yield* Effect.try({
    try: () => splitArgs(process.env.STORYDIFF_XCODEBUILD_ARGS ?? ''),
    catch: (cause) => new Failure({ message: `Cannot read xcodebuild-args (STORYDIFF_XCODEBUILD_ARGS): ${messageOf(cause)}`, cause }),
  });
  return {
    deviceId,
    outDir: path.resolve(outArg),
    scheme: str('scheme'),
    appDir,
    project,
    workspace,
    test,
    ignoreStoryNames,
    derivedData,
    themes,
    extraArgs,
  };
});

const capture = Effect.gen(function* () {
  const { deviceId, outDir, appDir, project, workspace, test, ignoreStoryNames, derivedData, themes, extraArgs, ...args } = yield* readArgs;
  const fs = yield* FileSystem;
  yield* fs.makeDirectory(outDir, { recursive: true });
  const manifestPath = path.join(outDir, 'manifest.json');
  const logFile = path.join(outDir, 'xcodebuild.log');
  const resultBundle = path.join(outDir, 'result.xcresult');
  // Drop the outputs of an earlier run into the same folder, so nothing stale gets validated or uploaded.
  yield* clearOutputs(outDir, ['manifest.json', 'xcodebuild.log', 'result.xcresult']);

  // ---- Does this commit have stories? ----

  const storyFile = yield* findStoryImport(appDir, '.swift', IMPORT_RE, SKIP_DIRS);
  if (!storyFile) {
    console.log(
      `No Storydiff stories in this commit (no *.swift under ${path.relative(process.cwd(), appDir) || '.'} imports Storydiff); recording none.`,
    );
    return yield* fs.writeFileString(manifestPath, '[]');
  }

  // ---- Which project or workspace? ----

  const [flag, container] = yield* containerArgs(appDir, project, workspace);
  const scheme = args.scheme || path.parse(container).name; // what Xcode calls the scheme of a new project
  const xcodebuildArgs = [
    'test',
    flag,
    container,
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

  // ---- Run xcodebuild ----

  console.log(`Stories found (e.g. ${path.relative(appDir, storyFile)}). Running, in ${path.relative(process.cwd(), appDir) || '.'}:`);
  const exitCode = yield* runXcodebuild(appDir, xcodebuildArgs, testEnv, logFile);

  // ---- Check what the test wrote ----

  const problems: string[] = [];
  if (exitCode !== 0) problems.push(`xcodebuild test failed (exit code ${exitCode}).`);
  yield* checkManifest(
    {
      outDir,
      platform: 'ios',
      themes,
      missingHint: ` to ${outDir}. Check that ${test ? `-only-testing:${test}` : `the ${scheme} scheme`} runs a test that calls StoryCapture.run().`,
      noStoriesWarning: `The test found no stories, although ${path.relative(appDir, storyFile)} imports Storydiff.`,
    },
    problems,
  );

  if (problems.length) {
    const uploaded = process.env.GITHUB_ACTIONS ? ' (uploaded with the result bundle as the storydiff-ios-logs-… artifact)' : '';
    return yield* new Failure({
      message: [
        ...problems.map((p) => `✗ ${p}`),
        `${yield* lastLines(logFile, 30)}\n---`,
        `Full xcodebuild output: ${logFile}${uploaded}`,
      ].join('\n'),
    });
  }
});

stopWithParent();
runMain(capture);
