// Running xcodebuild: which project or workspace it gets, and what of its output reaches the console.

import path from 'node:path';

import * as Effect from 'effect/Effect';
import { FileSystem } from 'effect/FileSystem';

import { progress, runLogged, shellQuote as quote, type Progress } from '../../../packages/native-core/scripts/capture-common.ts';
import { Failure } from '../../../packages/native-core/scripts/runtime.ts';

/** At most this many distinct error lines are echoed to the console (all are in the log). */
const MAX_ERROR_LINES = 25;

/** -project/-workspace arguments: the input, else the only workspace, else the only project. */
export const containerArgs = Effect.fnUntraced(function* (appDir: string, project: string, workspace: string) {
  const fs = yield* FileSystem;
  const given = workspace || project;
  if (given) {
    if (!(yield* fs.exists(path.join(appDir, given))))
      return yield* new Failure({ message: `${given} doesn't exist in ${appDir} at this commit.` });
    return [workspace ? '-workspace' : '-project', given] as const;
  }
  const entries = yield* fs.readDirectory(appDir);
  for (const [ext, flag, input] of [
    ['.xcworkspace', '-workspace', 'workspace'],
    ['.xcodeproj', '-project', 'project'],
  ] as const) {
    const found = entries.filter((e) => e.endsWith(ext));
    if (found.length > 1)
      return yield* new Failure({
        message: `Found several ${ext} in ${appDir} (${found.join(', ')}): set the ${input} input (--project in the CLI).`,
      });
    if (found[0]) return [flag, found[0]] as const;
  }
  return yield* new Failure({
    message: `No .xcworkspace or .xcodeproj in ${appDir}: set working-directory, or the project or workspace input (--project in the CLI).`,
  });
});

/** Says what of xcodebuild's output is worth it, line by line, and knows what it is doing. */
const xcodebuildSummary = (say: Progress['say']) => {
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

  const onLine = (line: string): void => {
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
  };
  return { onLine, phase: () => phase };
};

/** Run xcodebuild, with the full output in the log and a summary on the console. Gives its exit code. */
export const runXcodebuild = Effect.fnUntraced(function* (
  appDir: string,
  xcodebuildArgs: string[],
  testEnv: Record<string, string>,
  logFile: string,
) {
  console.log(
    `  ${Object.entries(testEnv)
      .map(([k, v]) => `${k}=${quote(v)}`)
      .join(' ')} \\`,
  );
  console.log(`  xcodebuild ${xcodebuildArgs.map(quote).join(' ')}`);
  console.log(`  full output: ${logFile}`);

  const summary = yield* progress;
  const { say } = summary;
  const { onLine, phase } = xcodebuildSummary(say);
  const exitCode = yield* runLogged(
    'xcodebuild',
    xcodebuildArgs,
    { cwd: appDir, env: { NSUnbufferedIO: 'YES', ...testEnv }, extendEnv: true },
    { logFile, summary, onLine, what: phase, hint: ' Capture needs macOS with Xcode.' },
  );
  say(`xcodebuild exited with code ${exitCode}`);
  return exitCode;
});
