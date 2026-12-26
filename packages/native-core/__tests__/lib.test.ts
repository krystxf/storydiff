import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it, test } from 'node:test';

import * as Effect from 'effect/Effect';
import * as Exit from 'effect/Exit';
import * as Fiber from 'effect/Fiber';
import * as Scope from 'effect/Scope';
import * as TestClock from 'effect/testing/TestClock';
import { PNG } from 'pngjs';

import {
  DEMO_MODE,
  ANIMATION_SCALES,
  adbExecutable,
  keepScreen,
  pinScreen,
  readyDevices,
  variantApks,
  waitForBoot,
} from '../scripts/android.ts';
import {
  ignoredStoryNames,
  listStories,
  manifestEntrySchema,
  pad,
  parseJson,
  safe,
  safeId,
  splitArgs,
  storybookIndexSchema,
  storyKey,
} from '../scripts/lib.ts';
import { currentFlavor, FLAVORS, isPlatform } from '../scripts/platforms.ts';
import type { Failure } from '../scripts/runtime.ts';
import { iosSimulators, runtimeName, simulatorListSchema, version } from '../scripts/simulators.ts';
import { run, tempDir } from './helpers.ts';

test('splitArgs: splits like a POSIX shell without expanding', () => {
  assert.deepEqual(splitArgs(''), []);
  assert.deepEqual(splitArgs("  -skipMacroValidation 'OTHER_SWIFT_FLAGS=$(inherited) -D CI'  "), [
    '-skipMacroValidation',
    'OTHER_SWIFT_FLAGS=$(inherited) -D CI',
  ]);
  assert.deepEqual(splitArgs('--stacktrace -Dorg.gradle.jvmargs="-Xmx4g -Dx=\\"y\\"" a\\ b'), [
    '--stacktrace',
    '-Dorg.gradle.jvmargs=-Xmx4g -Dx="y"',
    'a b',
  ]);
  assert.deepEqual(splitArgs(`"" ''`), ['', '']);
  assert.throws(() => splitArgs("CODE_SIGNING_ALLOWED='NO"), /Unterminated ' quote/);
});

test('safe: file and URL safe slugs', () => {
  assert.equal(safe('ios__ui-button--primary__dark'), 'ios__ui-button--primary__dark');
  assert.equal(safe('UI/Button › Primary'), 'UI-Button---Primary');
});

test('storyKey: keys of ASCII ids are what they always were, other ids get a key of their own', () => {
  // Approvals and cached captures are kept under these keys: they must not change.
  assert.equal(storyKey('ios', 'ui-button--primary', 'dark'), 'ios__ui-button--primary__dark');
  assert.equal(storyKey('android', 'components-hintrow--custom-content', 'light'), 'android__components-hintrow--custom-content__light');
  for (const id of ['a--b', 'Button_2--v1.0', '--primary', 'x'.repeat(200)]) {
    assert.equal(safeId(id), id);
    assert.equal(storyKey('ios', id, 'light'), safe(`ios__${id}__light`));
  }

  assert.notEqual(storyKey('ios', 'ボタン--primary', 'light'), storyKey('ios', 'カード--primary', 'light'));
  assert.match(storyKey('ios', 'ボタン--primary', 'light'), /^ios__-----primary_[0-9a-f]{8}__light$/);
  assert.match(safeId('x'.repeat(201)), /^x{180}_[0-9a-f]{8}$/); // a file name has 255 bytes at most
});

test('pad: top-left aligned on a transparent canvas', () => {
  const src = new PNG({ width: 1, height: 1 });
  src.data.set([10, 20, 30, 255]);
  const out = pad(src, 2, 2);
  assert.deepEqual([...out.data], [10, 20, 30, 255, 255, 255, 255, 0, 255, 255, 255, 0, 255, 255, 255, 0]);
});

test('listStories: stories only, without ignored names', () => {
  const index = {
    entries: {
      a: { type: 'story', id: 'ui-button--primary', title: 'UI/Button', name: 'Primary' },
      b: { type: 'docs', id: 'ui-button--docs', title: 'UI/Button', name: 'Docs' },
      c: { type: 'story', id: 'ui-button--all-variants', title: 'UI/Button', name: 'All Variants' },
    },
  };
  assert.deepEqual(
    listStories(index, ignoredStoryNames({})).map((s) => s.id),
    ['ui-button--primary'],
  );
  assert.deepEqual(
    listStories(index, ignoredStoryNames({ STORYDIFF_IGNORE_STORY_NAMES: ' primary ,' })).map((s) => s.id),
    ['ui-button--all-variants'],
  );
  assert.deepEqual(ignoredStoryNames({ STORYDIFF_IGNORE_STORY_NAMES: '' }), []);
});

describe('parseJson', () => {
  const story = { id: 'a--b', title: 'A', name: 'B' };
  const failure = (read: Effect.Effect<object, Failure>) => Effect.runSync(Effect.flip(read)).message;

  it('gives what fits the schema, without the fields it does not name', () => {
    const entry = { ...story, platform: 'ios', theme: 'light', file: null, error: 'boom' };
    assert.deepEqual(Effect.runSync(parseJson(manifestEntrySchema, JSON.stringify({ ...entry, new: 1 }), 'm')), entry);
    const index = { entries: { 'a--b': { ...story, type: 'story', importPath: './A.stories.tsx' } } };
    assert.deepEqual(Effect.runSync(parseJson(storybookIndexSchema, JSON.stringify({ v: 5, ...index }), 'i')), index);
    const devices = { 'com.apple.CoreSimulator.SimRuntime.iOS-18-2': [{ udid: 'a', name: 'iPhone', state: 'Booted', isAvailable: true }] };
    assert.deepEqual(Effect.runSync(parseJson(simulatorListSchema, JSON.stringify({ devices }), 'd')), { devices });
  });

  it('names what does not fit, and where', () => {
    assert.match(failure(parseJson(manifestEntrySchema, '{"id":', 'm.json')), /^m\.json is not valid JSON \(/);
    assert.match(failure(parseJson(manifestEntrySchema, JSON.stringify(story), 'm.json')), /^m\.json cannot be read: [^]*\["platform"\]/);
    assert.match(failure(parseJson(storybookIndexSchema, '{}', 'The index')), /^The index cannot be read: [^]*\["entries"\]/);
    assert.match(failure(parseJson(simulatorListSchema, '{"devices":{"a":[{}]}}', 'The list')), /^The list cannot be read: [^]*\["udid"\]/);
  });
});

test('flavors: STORYDIFF_FLAVOR picks one, anything else is an error', () => {
  assert.equal(currentFlavor({ STORYDIFF_FLAVOR: 'ios' }).id, 'storydiff-ios');
  assert.equal(currentFlavor({ STORYDIFF_FLAVOR: 'android' }).id, 'storydiff-android');
  assert.deepEqual(currentFlavor({ STORYDIFF_FLAVOR: 'react-native' }).platforms, ['ios', 'android']);
  assert.throws(() => currentFlavor({}), /Set STORYDIFF_FLAVOR to ios, android, react-native/);
  assert.throws(() => currentFlavor({ STORYDIFF_FLAVOR: 'toString' }), /Set STORYDIFF_FLAVOR/);
  for (const f of Object.values(FLAVORS)) assert.ok(f.platforms.every(isPlatform));
  assert.equal(isPlatform('web'), false);
});

test('simulators: iOS runtimes newest first, unavailable devices dropped', () => {
  const devices = {
    'com.apple.CoreSimulator.SimRuntime.iOS-18-2': [{ udid: 'a', name: 'iPhone 16', state: 'Shutdown' }],
    'com.apple.CoreSimulator.SimRuntime.iOS-27-1': [
      { udid: 'b', name: 'iPhone Duo', state: 'Shutdown' },
      { udid: 'c', name: 'iPhone 17', state: 'Shutdown', isAvailable: false },
    ],
    'com.apple.CoreSimulator.SimRuntime.iOS-18-10': [{ udid: 'd', name: 'iPad', state: 'Booted' }],
    'com.apple.CoreSimulator.SimRuntime.watchOS-11-0': [{ udid: 'e', name: 'Watch', state: 'Shutdown' }],
  };
  assert.deepEqual(
    iosSimulators(devices).map((d) => d.udid),
    ['b', 'd', 'a'],
  );
  assert.deepEqual(version('com.apple.CoreSimulator.SimRuntime.iOS-18-2'), [18, 2]);
  assert.deepEqual(version('27.2'), [27, 2]);
  assert.equal(runtimeName('com.apple.CoreSimulator.SimRuntime.iOS-18-2'), 'iOS 18.2');
});

test('android: ready devices from adb devices, adb from the SDK or PATH', async () => {
  const out =
    'List of devices attached\nemulator-5554\tdevice\nemulator-5556\toffline\nR58M\tunauthorized\n10.0.0.2:5555   device product:x\n\n';
  assert.deepEqual(readyDevices(out), ['emulator-5554', '10.0.0.2:5555']);
  assert.deepEqual(readyDevices('List of devices attached\n'), []);
  assert.equal(await run(adbExecutable({ ANDROID_HOME: '/nonexistent' })), 'adb');
  assert.equal(await run(adbExecutable({})), 'adb');
  assert.equal(ANIMATION_SCALES.length, 3);
});

for (const [what, answer] of [
  ['never boots', Effect.succeed('')],
  ['stops answering', Effect.never],
] as const) {
  test(`android: a device that ${what} is waited for as long as the time limit`, async () => {
    const error = await Effect.gen(function* () {
      const waiting = yield* Effect.forkChild(Effect.flip(waitForBoot(() => answer, 'emulator-5554', 300)));
      yield* TestClock.adjust('299 seconds');
      assert.equal(waiting.pollUnsafe(), undefined);
      yield* TestClock.adjust('1 second');
      return yield* Fiber.join(waiting);
    }).pipe(Effect.provide(TestClock.layer()), Effect.runPromise);
    assert.equal(error.message, "emulator-5554 didn't finish booting within 300 s.");
  });
}

test('android: what pins the screen is put back', () => {
  const before = {
    window_animation_scale: '1.0',
    transition_animation_scale: '0.5',
    animator_duration_scale: '1',
    stay_on_while_plugged_in: '0',
  };
  const settings = new Map<string, string>(Object.entries(before));
  let night = 'yes';
  let isDemo = false;
  const shell = (command: string): string => {
    const [program, ...args] = command.split(' ');
    const [, , key = '', value = ''] = args;
    if (command.startsWith('settings get')) return settings.get(key) ?? 'null';
    if (command.startsWith('settings put')) settings.set(key, value);
    if (command.startsWith('settings delete')) settings.delete(key);
    if (command === 'svc power stayon true') settings.set('stay_on_while_plugged_in', '15');
    if (command.startsWith('cmd uimode night')) night = args[2] ?? night;
    if (command.includes(DEMO_MODE)) {
      settings.set('sysui_demo_allowed', '1');
      isDemo = true;
    }
    if (program === 'am' && args.includes('exit')) isDemo = false;
    return command === 'cmd uimode night' ? `Night mode: ${night}` : '';
  };
  const inShell = (command: string) => Effect.sync(() => shell(command));
  const screen = Scope.makeUnsafe();
  const byHand = Effect.runSync(Scope.provide(screen)(keepScreen(inShell, '/My SDK/adb', 'R58M123')));
  const [, commands = ''] = /^"\/My SDK\/adb" -s R58M123 shell "([^"]*)"$/.exec(byHand) ?? [];
  // What is printed for a run that is killed does the same.
  for (const putBack of [() => commands.split('; ').forEach(shell), () => Effect.runSync(Scope.close(screen, Exit.void))]) {
    Effect.runSync(pinScreen(inShell, 'R58M123', () => {}));
    shell('cmd uimode night no');
    assert.ok(isDemo);
    assert.deepEqual(
      ANIMATION_SCALES.map((key) => settings.get(key)),
      ['0', '0', '0'],
    );
    putBack();
    assert.deepEqual([Object.fromEntries(settings), night, isDemo], [before, 'yes', false]);
  }
});

test('android: the gesture bar is hidden until the end on an emulator, and never on a phone', async () => {
  const sentTo = async (serial: string): Promise<string[]> => {
    const sent: string[] = [];
    const shell = (command: string) =>
      Effect.sync(() => {
        if (command.startsWith('cmd statusbar')) sent.push(command);
        return '';
      });
    await Effect.runPromise(
      Effect.scoped(
        Effect.andThen(
          keepScreen(shell, '/sdk/adb', serial),
          pinScreen(shell, serial, () => {}),
        ),
      ),
    );
    return sent;
  };
  assert.deepEqual(await sentTo('emulator-5554'), ['cmd statusbar send-disable-flag home recents', 'cmd statusbar send-disable-flag none']);
  assert.deepEqual(await sentTo('R58M123'), []);
});

test('android: an emulator that cannot hide its gesture bar is used with it', async () => {
  const shell = (command: string) => (command.startsWith('cmd statusbar') ? Effect.fail('exit 255') : Effect.succeed(''));
  await Effect.runPromise(pinScreen(shell, 'emulator-5554', () => {}));
});

/** What asking for demo mode prints on a device with these commands. */
const askForDemoMode = async (device: string): Promise<string[]> => {
  const loops: string[] = [];
  const shell = (command: string) =>
    Effect.sync(() => {
      if (command.includes('until ')) loops.push(execFileSync('sh', ['-c', `${device}\n${command}`], { encoding: 'utf8' }));
      return '';
    });
  await run(pinScreen(shell, 'emulator-5554', () => {}));
  return loops;
};

test('android: demo mode is asked for until the status bar has it, also when that misses the first writes of what allows it', async () => {
  // As on Android 15, whose status bar has just started. Android does not announce a value that is there already.
  const device = `
    settings() { writes=$((writes + 1)); [ $writes -gt 2 ] && [ "$4" != "$stored" ] && isAllowed=true; stored=$4; }
    am() { asked=$((asked + 1)); [ $asked -lt 5 ] || exit 1; [ -n "$isAllowed" ] && isDemo=true; }
    dumpsys() { echo "isInDemoMode=\${isDemo:-false}"; }
    getprop() { echo 35; }
    sleep() { :; }`;
  assert.deepEqual(await askForDemoMode(device), ['isInDemoMode=true\n']);
});

test('android: demo mode that is on already is allowed again, because the status bar ignores the clock without that', async () => {
  assert.deepEqual(await askForDemoMode('settings() { echo "$4"; }; dumpsys() { echo isInDemoMode=true; }'), ['1\nisInDemoMode=true\n']);
});

test('android: demo mode is asked for once where the status bar does not say whether it has it', async () => {
  const device = 'settings() { :; }; am() { echo asked; }; dumpsys() { :; }; getprop() { echo 30; }; sleep() { exit 1; }';
  assert.deepEqual(await askForDemoMode(device), ['asked\n']);
});

test('android: a command that is stopped is run again, and one that fails keeps no other setting from being put back and is named', async (t) => {
  const said = t.mock.method(console, 'error', () => {});
  let ran: string[] = [];
  const shell = (command: string) =>
    Effect.suspend(() => {
      ran.push(command);
      if (command.endsWith('command exit')) return Effect.fail('offline');
      const isFirst = ran.filter((other) => other === command).length === 1;
      if (command === 'cmd uimode night no' && isFirst) return Effect.fail('SIGINT'); // a second Ctrl+C can reach adb while it starts
      return Effect.succeed(command === 'cmd uimode night' ? 'Night mode: no' : '1');
    });
  await Effect.runPromise(
    Effect.scoped(
      Effect.andThen(
        keepScreen(shell, String.raw`C:\sdk\adb.exe`, 'R58M123'),
        Effect.sync(() => (ran = [])),
      ),
    ),
  );
  assert.deepEqual([ran.length, ran.at(-1)], [11, 'cmd uimode night no']);
  assert.match(
    String(said.mock.calls[0]?.arguments),
    /could be put back.*\n {2}C:\\sdk\\adb\.exe -s R58M123 shell "am broadcast [^;]* -e command exit"$/,
  );
});

test('android: a device that hangs while its settings are put back is not waited for', async () => {
  let isHanging = false;
  const shell = () => Effect.suspend(() => (isHanging ? Effect.never : Effect.succeed('1')));
  const closing = Effect.scoped(
    Effect.andThen(
      keepScreen(shell, '/sdk/adb', 'R58M123'),
      Effect.sync(() => (isHanging = true)),
    ),
  );
  await Effect.gen(function* () {
    const closed = yield* Effect.forkChild(closing);
    yield* TestClock.adjust('2 minutes');
    assert.ok(closed.pollUnsafe());
  }).pipe(Effect.provide(TestClock.layer()), Effect.runPromise);
});

test('android: a device that hangs while its settings are read is not waited for', async () => {
  const reading = Effect.scoped(keepScreen(() => Effect.never, '/sdk/adb', 'R58M123'));
  await Effect.gen(function* () {
    const stopped = yield* Effect.forkChild(Effect.timeoutOption(reading, '1 second'));
    yield* TestClock.adjust('1 second');
    assert.ok(stopped.pollUnsafe());
  }).pipe(Effect.provide(TestClock.layer()), Effect.runPromise);
});

test('android: the APKs of a variant, with any number of flavor dimensions', async () => {
  const root = tempDir();
  const build = (dir: string, variantName: string, apk: string): string => {
    fs.mkdirSync(path.join(root, dir), { recursive: true });
    fs.writeFileSync(path.join(root, dir, apk), '');
    fs.writeFileSync(path.join(root, dir, 'output-metadata.json'), JSON.stringify({ variantName, elements: [{ outputFile: apk }] }));
    return path.join(root, dir, apk);
  };
  const debug = build('debug', 'debug', 'app-debug.apk');
  const app = build('freeProd/debug', 'freeProdDebug', 'app-free-prod-debug.apk');
  const tests = build('androidTest/freeProd/debug', 'freeProdDebugAndroidTest', 'app-free-prod-debug-androidTest.apk');
  assert.deepEqual(await run(variantApks(root, 'debug')), [debug]);
  assert.deepEqual(await run(variantApks(root, 'freeProdDebug')), [app]);
  assert.deepEqual(await run(variantApks(root, 'freeProdDebugAndroidTest')), [tests]);
  assert.deepEqual(await run(variantApks(root, 'release')), []);
  assert.deepEqual(await run(variantApks(path.join(root, 'missing'), 'debug')), []);

  fs.writeFileSync(path.join(root, 'debug/output-metadata.json'), '{"variantName":"debug","elements":[{}]}');
  const error = await run(Effect.flip(variantApks(root, 'debug')));
  assert.match(error.message, /output-metadata\.json cannot be read: [^]*\["outputFile"\]/);
});
