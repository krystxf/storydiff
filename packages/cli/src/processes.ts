// The commands that take long. Each leads a process group of its own, so that a signal to storydiff
// also stops what the command started, and nothing goes on in a folder that is being removed.

import fs from 'node:fs';
import path from 'node:path';

import * as Effect from 'effect/Effect';
import { FileSystem } from 'effect/FileSystem';
import * as ChildProcess from 'effect/process/ChildProcess';
import type { ChildProcessHandle } from 'effect/process/ChildProcessSpawner';

import { attempt, STOP_TIMEOUT, stopSignal, wordsOf } from './runtime.ts';

/** Whether a command succeeded. What stops storydiff goes on to its process group, all of which is waited for, and then killed. */
const succeeds = (child: ChildProcessHandle) =>
  child.exitStatus.pipe(
    Effect.map((status) => status._tag === 'Exited' && status.code === 0),
    Effect.onInterrupt(() => {
      // SIGQUIT would end a program before it can clean up: the temporary profile of a browser would stay.
      const killSignal = stopSignal() === 'SIGQUIT' ? 'SIGTERM' : stopSignal();
      return Effect.ignore(child.kill({ killSignal, forceKillAfter: STOP_TIMEOUT }));
    }),
  );

/**
 * A file for the output of a command that can leave a process running, which then holds that output
 * open: node does not end before a pipe does.
 */
export const outputFile = Effect.gen(function* () {
  const disk = yield* FileSystem;
  const file = yield* Effect.acquireRelease(disk.makeTempFile({ prefix: 'storydiff-output-' }), (made) =>
    Effect.ignore(disk.remove(path.dirname(made), { recursive: true })),
  );
  const fd = yield* Effect.acquireRelease(
    attempt(() => fs.openSync(file, 'w')),
    (open) => Effect.sync(() => fs.closeSync(open)),
  );
  return { fd, text: Effect.map(disk.readFileString(file), (text) => text.trim()) };
});

/**
 * Run a git command that can take long (a checkout with its hooks, a clone, a fetch): whether it
 * worked, and what it said. What a hook leaves running is not stopped, and not waited for.
 */
export const runGit = Effect.fnUntraced(
  function* (args: string[], cwd: string) {
    const said = yield* outputFile;
    const child = yield* ChildProcess.make('git', args, { cwd, stdin: 'ignore', stdout: 'ignore', stderr: said.fd });
    yield* Effect.asVoid(child.unref); // or its whole group would be stopped with it
    const didSucceed = yield* succeeds(child);
    return { ok: didSucceed, said: yield* said.text };
  },
  Effect.scoped,
  Effect.catch((e) => Effect.succeed({ ok: false, said: wordsOf(e) })),
);

/** What the commands of one run of the CLI have in common: their environment, and where they print. Their errors go to stderr. */
export type ForCommands = { env: NodeJS.ProcessEnv; stdout: 'inherit' | number };

/**
 * Run a command; false if it failed, and then nothing that it started is left. It runs in a session of
 * its own, so also in a process group of its own: what it starts (`a && b` runs in a shell) can be
 * stopped with it, except a process that leaves the group. The session has no terminal, so there is no
 * keyboard input, and a question on /dev/tty fails too.
 */
export const runChild = Effect.fnUntraced(
  function* ({ env, stdout }: ForCommands, command: string, args: string[], options: ChildProcess.CommandOptions = {}) {
    const child = yield* ChildProcess.make(command, args, {
      env,
      stdin: 'ignore',
      stdout,
      stderr: 'inherit',
      forceKillAfter: STOP_TIMEOUT,
      ...options,
    });
    const didSucceed = yield* succeeds(child);
    if (didSucceed) yield* Effect.asVoid(child.unref); // what it leaves running stays, such as the daemon of a build tool
    return didSucceed;
  },
  Effect.scoped,
  Effect.orElseSucceed(() => false),
);

const ext = path.extname(import.meta.filename); // .ts from a checkout, .js from the npm package

/** The file of one of the storydiff scripts, e.g. `native/ios/capture`. */
export const scriptFile = (name: string): string => path.join(import.meta.dirname, name + ext);

/** Run one of the storydiff scripts; false if it failed. */
export const runScript = (settings: ForCommands, name: string, args: string[], extraEnv: NodeJS.ProcessEnv = {}) =>
  runChild(settings, process.execPath, [scriptFile(name), ...args], { env: { ...settings.env, ...extraEnv } });

/** Open a file or a page in the browser. Every failure is ignored. */
export const openInBrowser = Effect.fnUntraced(
  function* (target: string) {
    const [command, args] =
      process.platform === 'darwin'
        ? ['open', [target]]
        : process.platform === 'win32'
          ? ['cmd', ['/c', 'start', '', target]]
          : ['xdg-open', [target]];
    const child = yield* ChildProcess.make(command, args, { stdin: 'ignore', stdout: 'ignore', stderr: 'ignore' });
    yield* Effect.asVoid(child.unref);
  },
  Effect.scoped,
  Effect.orElseSucceed(() => {}),
);

/** Whether a process is running. */
export function isRunning(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e instanceof Error && 'code' in e && e.code === 'EPERM'; // it is, as another user's
  }
}
