import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { text } from 'node:stream/consumers';
import { describe, it } from 'node:test';

import * as Effect from 'effect/Effect';

import { nodeServices, output, SIGNAL_EXIT, type StopSignal } from '../src/runtime.ts';

const packageRoot = path.join(import.meta.dirname, '..');

/** Run a program with runMain() in a process of its own; `signal` is sent once it says "ready". */
async function runProgram(program: string, signal?: StopSignal): Promise<{ code: number | null; said: string }> {
  const script = `
    import * as Effect from 'effect/Effect';
    import { attempt, Failure, runMain } from './src/runtime.ts';
    const say = (text) => Effect.sync(() => console.error(text));
    ${program}`;
  const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', '--input-type=module', '-e', script], {
    cwd: packageRoot,
    stdio: ['ignore', 'ignore', 'pipe'],
  });
  if (signal) child.stderr.once('data', () => child.kill(signal));
  const ended = new Promise<number | null>((resolve) => child.once('exit', resolve));
  const [said, code] = await Promise.all([text(child.stderr), ended]);
  return { code, said };
}
const withCleanup = (use: string): string =>
  `runMain(Effect.andThen(Effect.acquireRelease(say('ready'), () => Effect.andThen(Effect.sleep(50), say('undone'))), ${use}));`;

describe('runtime.ts', { concurrency: true }, () => {
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP', 'SIGQUIT'] as const) {
    it(`undoes what was set up on ${signal}, and exits with its code`, async () => {
      assert.deepEqual(await runProgram(withCleanup('Effect.never'), signal), { code: SIGNAL_EXIT[signal], said: 'ready\nundone\n' });
    });
  }

  it('prints a failure, undoes what was set up and exits with 1', async () => {
    const result = await runProgram(withCleanup(`new Failure({ message: 'No Storybook here.' })`));
    assert.deepEqual(result, { code: 1, said: 'ready\nNo Storybook here.\nundone\n' });
  });

  it('prints only the message of what a function threw', async () => {
    assert.deepEqual(await runProgram(`runMain(attempt(() => JSON.parse('{')));`), {
      code: 1,
      said: "Expected property name or '}' in JSON at position 1 (line 1 column 2)\n",
    });
  });

  it('prints why a file could not be read', async () => {
    const program = `import { FileSystem } from 'effect/FileSystem'; runMain(Effect.flatMap(FileSystem, (fs) => fs.readFile('nowhere')));`;
    assert.deepEqual(await runProgram(program), { code: 1, said: "ENOENT: no such file or directory, open 'nowhere'\n" });
  });

  it('exits with 0, or with the code that the program sets', async () => {
    assert.equal((await runProgram(withCleanup('Effect.void'))).code, 0);
    assert.equal((await runProgram(withCleanup('Effect.sync(() => { process.exitCode = 3; })'))).code, 3);
    const interrupted = 'Effect.onInterrupt(Effect.never, () => Effect.sync(() => { process.exitCode = 1; }))';
    assert.equal((await runProgram(withCleanup(interrupted), 'SIGINT')).code, 1);
  });

  it('says what a cleanup threw, also after a signal', async () => {
    const program = `runMain(Effect.andThen(Effect.acquireRelease(say('ready'), () => Effect.sync(() => { throw new Error('disk full'); })), Effect.never));`;
    const { code, said } = await runProgram(program, 'SIGTERM');
    assert.equal(code, 143);
    assert.match(said, /Error: disk full/);
  });

  it('prints all of what a pipe does not take at once, also after a signal', async () => {
    const long = `Effect.onInterrupt(Effect.never, () => say('x'.repeat(200_000)))`; // a pipe holds 64 KB
    const { said } = await runProgram(`runMain(Effect.andThen(say('ready'), ${long}));`, 'SIGTERM');
    assert.equal(said.length, 'ready\n'.length + 200_001);
  });

  const run = <A, E>(effect: Effect.Effect<A, E, Effect.Services<ReturnType<typeof output>>>): Promise<A> =>
    Effect.runPromise(Effect.provide(effect, nodeServices));

  it('gives what a command printed, and what it said when it failed', async () => {
    assert.equal(await run(output('sh', ['-c', 'echo out; echo err >&2'])), 'out\n');
    const failed = await run(Effect.flip(output('sh', ['-c', 'echo out; echo err >&2; exit 3'])));
    assert.deepEqual([failed.stdout, failed.stderr], ['out\n', 'err\n']);
    assert.match(failed.message, /^Command failed \(exit code 3\): sh -c .*\nerr$/s);
    assert.match((await run(Effect.flip(output('no-such-command', [])))).message, /no-such-command/);
  });

  it('ends a command that takes too long, also one that ignores the signal', async () => {
    const start = Date.now();
    const command = output('sh', ['-c', 'trap "" TERM; echo; while :; do sleep 0.05; done'], { forceKillAfter: '100 millis' });
    assert.equal((await run(Effect.flip(Effect.timeout(command, '200 millis'))))._tag, 'TimeoutError');
    assert.ok(Date.now() - start < 3000);
  });

  it('is the same file in native-core, which has its own copy', () => {
    const read = (file: string): string => fs.readFileSync(path.join(packageRoot, '..', file), 'utf8');
    assert.equal(read('native-core/scripts/runtime.ts'), read('cli/src/runtime.ts'));
  });
});
