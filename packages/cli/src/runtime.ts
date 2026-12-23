// How a script of storydiff runs as an Effect program: what it can use, how it fails, how a signal
// stops it, and how it runs another command.
//
// packages/cli/src and packages/native-core/scripts have the same file, because each action runs
// with one of the packages only. A test fails when they differ.

// Not @effect/platform-node, which is the same for these and brings a Redis client along.
import * as NodeChildProcessSpawner from '@effect/platform-node-shared/NodeChildProcessSpawner';
import * as NodeFileSystem from '@effect/platform-node-shared/NodeFileSystem';
import * as NodePath from '@effect/platform-node-shared/NodePath';
import * as Cause from 'effect/Cause';
import * as Data from 'effect/Data';
import * as Effect from 'effect/Effect';
import * as Exit from 'effect/Exit';
import type { FileSystem } from 'effect/FileSystem';
import * as Layer from 'effect/Layer';
import { isPlatformError } from 'effect/PlatformError';
import * as ChildProcess from 'effect/process/ChildProcess';
import type { ChildProcessSpawner } from 'effect/process/ChildProcessSpawner';
import * as Runtime from 'effect/Runtime';
import type { Scope } from 'effect/Scope';
import * as Stream from 'effect/Stream';

import { messageOf } from './errors.ts';

/** Files and child processes: what runMain() gives a program, and a test has to provide. */
export type NodeServices = FileSystem | ChildProcessSpawner;
export const nodeServices: Layer.Layer<NodeServices> = NodeChildProcessSpawner.layer.pipe(
  Layer.provideMerge(NodeFileSystem.layer),
  Layer.provide(NodePath.layer),
);

/** Why a script cannot go on, in words for the user. */
export class Failure extends Data.TaggedError('Failure')<{ readonly message: string; readonly cause?: unknown }> {}

/** What `run` returns. What it throws becomes a Failure with the same message. */
export const attempt = <A>(run: () => A): Effect.Effect<A, Failure> =>
  Effect.try({ try: run, catch: (cause) => new Failure({ message: messageOf(cause), cause }) });

/**
 * What an error says. For a file that is what Node says: the message of Effect's own error leaves out
 * the reason ("Unknown: FileSystem.writeFile" for a full disk).
 */
export const wordsOf = (error: unknown): string => messageOf(isPlatformError(error) && error.cause instanceof Error ? error.cause : error);

/** The signals that stop a run, with the exit code that says so. */
export const SIGNAL_EXIT = { SIGINT: 130, SIGTERM: 143, SIGHUP: 129, SIGQUIT: 131 } as const;
export type StopSignal = keyof typeof SIGNAL_EXIT;
const STOP_SIGNALS = ['SIGINT', 'SIGTERM', 'SIGHUP', 'SIGQUIT'] as const satisfies StopSignal[];

let stoppedBy: StopSignal | undefined;
/** The signal that is stopping this process, for the commands it has to stop too. */
export const stopSignal = (): StopSignal | undefined => stoppedBy;

/**
 * Run a script. A signal interrupts the program, and the process ends once everything is undone that
 * the program has set up; a second signal does not cut that short. An error ends it with code 1 and is
 * printed as its message only. A program that ends with another exit code, and nothing to say, sets
 * process.exitCode, also when it was interrupted.
 *
 * Not NodeRuntime.runMain: that one handles SIGINT and SIGTERM only, and exits with 130 for both.
 */
export function runMain(
  program: Effect.Effect<unknown, { readonly message: string }, NodeServices | Scope>,
  onStop: (signal: StopSignal) => void = () => {},
): void {
  const run = Runtime.makeRunMain(({ fiber }) => {
    const stop = (signal: StopSignal): void => {
      if (stoppedBy) return;
      stoppedBy = signal;
      onStop(signal);
      fiber.interruptUnsafe();
    };
    for (const signal of STOP_SIGNALS) process.on(signal, stop);
    fiber.addObserver((exit) => {
      for (const signal of STOP_SIGNALS) process.off(signal, stop);
      // A cleanup that throws would be silent, as everything else is once the program was interrupted.
      const defects = Exit.isFailure(exit) ? exit.cause.reasons.filter(Cause.isDieReason) : [];
      for (const { defect } of defects) console.error(defect);
      // process.exit() drops what a pipe has not taken yet, and a pipe takes 64 KB at a time.
      const end = (code: number | string): unknown => process.stdout.write('', () => process.stderr.write('', () => process.exit(code)));
      if (stoppedBy) end(process.exitCode ?? SIGNAL_EXIT[stoppedBy]);
      else if (Exit.isFailure(exit)) end(1);
    });
  });
  program.pipe(
    Effect.tapError((error) => Effect.sync(() => console.error(wordsOf(error)))),
    Effect.scoped,
    Effect.provide(nodeServices),
    run({ disableErrorReporting: true }),
  );
}

/** A command gets this long to end after a signal; then it is killed. Without a limit, one that ignores the signal is waited for. */
export const STOP_TIMEOUT = '5 seconds';

/** A command that could not be started, or that failed: `stderr` is what it said. */
export class CommandFailed extends Data.TaggedError('CommandFailed')<{
  readonly message: string;
  readonly stdout: string;
  readonly stderr: string;
  readonly cause?: unknown;
}> {}

/** The bytes a command prints, such as a screenshot. It gets no keyboard input, and ends with the effect: after a timeout too. */
export const outputBytes = Effect.fnUntraced(
  function* (command: string, args: readonly string[], options: ChildProcess.CommandOptions = {}) {
    // In this process's group, so that Ctrl+C in a terminal reaches it, and what it leaves running stays.
    const child = yield* ChildProcess.make(command, args, {
      stdin: 'ignore',
      detached: false,
      forceKillAfter: STOP_TIMEOUT,
      ...options,
    });
    const [stdout, stderr, status] = yield* Effect.all(
      [Stream.mkUint8Array(child.stdout), Stream.mkString(Stream.decodeText(child.stderr)), child.exitStatus],
      { concurrency: 'unbounded' },
    );
    if (status._tag === 'Exited' && status.code === 0) return stdout;
    const how = status._tag === 'Exited' ? `exit code ${status.code}` : status.signal;
    const message = `Command failed (${how}): ${[command, ...args].join(' ')}\n${stderr}`.trimEnd();
    return yield* new CommandFailed({ message, stdout: new TextDecoder().decode(stdout), stderr });
  },
  Effect.scoped,
  Effect.catchTag('PlatformError', (cause) => new CommandFailed({ message: cause.message, stdout: '', stderr: '', cause })),
);

/** What a command prints, as text: otherwise as outputBytes(). */
export const output = (...command: Parameters<typeof outputBytes>) =>
  Effect.map(outputBytes(...command), (bytes) => new TextDecoder().decode(bytes));
