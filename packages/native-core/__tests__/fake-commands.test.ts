// Commands and time that a test decides on (fake-commands.ts, Effect's TestClock), with a wait as
// the scripts have them: the example to follow.
import assert from 'node:assert/strict';
import { it } from 'node:test';

import * as Effect from 'effect/Effect';
import * as Fiber from 'effect/Fiber';
import * as Schedule from 'effect/Schedule';
import * as TestClock from 'effect/testing/TestClock';

import { output, outputBytes } from '../scripts/runtime.ts';
import { fakeCommands } from './fake-commands.ts';

const booted = output('adb', ['shell', 'getprop', 'sys.boot_completed']).pipe(
  Effect.repeat({ until: (value) => value.trim() === '1', schedule: Schedule.spaced('2 seconds') }),
  Effect.timeout('3 minutes'),
);

it('a wait of a minute takes no time', async () => {
  const asked: string[] = [];
  const commands = fakeCommands((...command) => ({ stdout: asked.push(command.join(' ')) > 30 ? '1\n' : '\n' }));
  await Effect.gen(function* () {
    const waiting = yield* Effect.forkChild(booted);
    yield* TestClock.adjust('1 minute');
    yield* Fiber.join(waiting);
  }).pipe(Effect.provide([commands, TestClock.layer()]), Effect.runPromise);
  assert.equal(asked.length, 31);
  assert.equal(asked[0], 'adb shell getprop sys.boot_completed');
});

it('a command that hangs runs into the time limit', async () => {
  const error = await Effect.gen(function* () {
    const waiting = yield* Effect.forkChild(Effect.flip(booted));
    yield* TestClock.adjust('3 minutes');
    return yield* Fiber.join(waiting);
  }).pipe(Effect.provide([fakeCommands(() => Effect.never), TestClock.layer()]), Effect.runPromise);
  assert.equal(error._tag, 'TimeoutError');
});

it('a command that fails says why', async () => {
  const commands = fakeCommands(() => ({ stderr: 'no devices found', code: 1 }));
  const error = await booted.pipe(Effect.flip, Effect.provide(commands), Effect.runPromise);
  assert.equal(error.message, 'Command failed (exit code 1): adb shell getprop sys.boot_completed\nno devices found');
});

it('a screenshot keeps its bytes', async () => {
  const png = Uint8Array.of(0x89, 0x50, 0xff, 0x00);
  const read = outputBytes('adb', ['exec-out', 'screencap', '-p']);
  assert.deepEqual(await read.pipe(Effect.provide(fakeCommands(() => ({ stdout: png }))), Effect.runPromise), png);
});
