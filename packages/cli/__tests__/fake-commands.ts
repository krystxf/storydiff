// Commands that a test answers itself. Not a test file itself (the runner picks *.test.ts).

import assert from 'node:assert/strict';

import * as Effect from 'effect/Effect';
import * as Layer from 'effect/Layer';
import { ChildProcessSpawner, ExitCode, make, makeHandle, ProcessId } from 'effect/process/ChildProcessSpawner';
import * as Sink from 'effect/Sink';
import * as Stream from 'effect/Stream';

export type Answer = { stdout?: string | Uint8Array; stderr?: string; code?: number };

/**
 * In place of real child processes: `answer` says what a command prints and how it ends. It is
 * called once per command, so it can record them. A command that takes long, or never ends, is an
 * effect that does.
 */
export const fakeCommands = (
  answer: (command: string, ...args: string[]) => Answer | Effect.Effect<Answer>,
): Layer.Layer<ChildProcessSpawner> =>
  Layer.succeed(
    ChildProcessSpawner,
    make((command) =>
      Effect.gen(function* () {
        assert.ok(command._tag === 'StandardCommand', 'A pipe of commands is not faked');
        const given = answer(command.command, ...command.args.map(String));
        const ended = yield* Effect.cached(Effect.isEffect(given) ? given : Effect.succeed(given));
        const print = (from: 'stdout' | 'stderr') => {
          const bytes = Effect.map(ended, ({ [from]: text = '' }) => (typeof text === 'string' ? new TextEncoder().encode(text) : text));
          return Stream.fromEffect(bytes);
        };
        const exitCode = Effect.map(ended, ({ code = 0 }) => ExitCode(code));
        return makeHandle({
          pid: ProcessId(1),
          exitCode,
          exitStatus: Effect.map(exitCode, (code) => ({ _tag: 'Exited', code })),
          isRunning: Effect.succeed(false),
          kill: () => Effect.void,
          stdin: Sink.drain,
          stdout: print('stdout'),
          stderr: print('stderr'),
          all: Stream.merge(print('stdout'), print('stderr')),
          getInputFd: () => Sink.drain,
          getOutputFd: () => Stream.empty,
          unref: Effect.succeed(Effect.void),
        });
      }),
    ),
  );
