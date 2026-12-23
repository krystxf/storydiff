// The commands that take long. Each leads a process group of its own, so that a signal to storydiff
// also stops what the command started, and nothing goes on in a folder that is being removed.

import * as Effect from 'effect/Effect';
import * as Fiber from 'effect/Fiber';
import * as ChildProcess from 'effect/process/ChildProcess';
import type { ChildProcessHandle } from 'effect/process/ChildProcessSpawner';
import * as Stream from 'effect/Stream';

import { STOP_TIMEOUT, stopSignal } from './runtime.ts';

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

/** Git's last words can come this long after its end. */
const LAST_WORDS = '250 millis';

/**
 * Run a git command that can take long (a checkout with its hooks, a clone, a fetch): whether it
 * worked, and what it said. What a hook leaves running is not waited for, though it holds git's
 * output open, and is not stopped.
 */
export const runGit = Effect.fnUntraced(
  function* (args: string[], cwd: string) {
    const child = yield* ChildProcess.make('git', args, { cwd, stdin: 'ignore', stdout: 'ignore' });
    yield* Effect.asVoid(child.unref); // or its whole group would be stopped with it
    let said = '';
    const listening = yield* Effect.forkScoped(
      Stream.runForEach(Stream.decodeText(child.stderr), (text) =>
        Effect.sync(() => {
          said += text;
        }),
      ),
    );
    const didSucceed = yield* succeeds(child);
    yield* Effect.timeoutOption(Fiber.await(listening), LAST_WORDS);
    return { ok: didSucceed, said: said.trim() };
  },
  Effect.scoped,
  Effect.catch(({ message }) => Effect.succeed({ ok: false, said: message })),
);

/**
 * Run a command; false if it failed, and then nothing that it started is left. It runs in a session of
 * its own, so also in a process group of its own: what it starts (`a && b` runs in a shell) can be
 * stopped with it, except a process that leaves the group. The session has no terminal, so there is no
 * keyboard input, and a question on /dev/tty fails too.
 */
export const runChild = Effect.fnUntraced(
  function* (command: string, args: string[], options: ChildProcess.CommandOptions) {
    const child = yield* ChildProcess.make(command, args, { stdin: 'ignore', forceKillAfter: STOP_TIMEOUT, ...options });
    const didSucceed = yield* succeeds(child);
    if (didSucceed) yield* Effect.asVoid(child.unref); // what it leaves running stays, such as the daemon of a build tool
    return didSucceed;
  },
  Effect.scoped,
  Effect.orElseSucceed(() => false),
);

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
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion
    return (e as NodeJS.ErrnoException).code === 'EPERM'; // it is, as another user's
  }
}
