import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';

import { PNG } from 'pngjs';

import { ANIMATION_SCALES, adbExecutable, pinScreen, readyDevices, saveScreen, variantApks } from '../scripts/android.ts';
import { ignoredStoryNames, listStories, pad, parseArgs, safe, safeId, splitArgs, storyKey } from '../scripts/lib.ts';
import { currentFlavor, FLAVORS, isPlatform } from '../scripts/platforms.ts';
import { iosSimulators, runtimeName, version } from '../scripts/simulators.ts';
import { tempDir } from './helpers.ts';

test('parseArgs: values, flags and empty values', () => {
  assert.deepEqual(parseArgs(['--out', 'dir', '--cleanup', '--themes', 'light,dark']), { out: 'dir', cleanup: true, themes: 'light,dark' });
  // An empty value (an unset input) reads as a flag, so stringArg() turns it into ''.
  assert.deepEqual(parseArgs(['--project', '', '--scheme', 'App']), { project: true, scheme: 'App' });
  assert.deepEqual(parseArgs(['--a', '--b', 'x', 'stray']), { a: true, b: 'x' });
});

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

test('android: ready devices from adb devices, adb from the SDK or PATH', () => {
  const out =
    'List of devices attached\nemulator-5554\tdevice\nemulator-5556\toffline\nR58M\tunauthorized\n10.0.0.2:5555   device product:x\n\n';
  assert.deepEqual(readyDevices(out), ['emulator-5554', '10.0.0.2:5555']);
  assert.deepEqual(readyDevices('List of devices attached\n'), []);
  assert.equal(adbExecutable({ ANDROID_HOME: '/nonexistent' }), 'adb');
  assert.equal(adbExecutable({}), 'adb');
  assert.equal(ANIMATION_SCALES.length, 3);
});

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
    if (command.startsWith('settings get')) return settings.get(args[2]) ?? 'null';
    if (command.startsWith('settings put')) settings.set(args[2], args[3]);
    if (command.startsWith('settings delete')) settings.delete(args[2]);
    if (command === 'svc power stayon true') settings.set('stay_on_while_plugged_in', '15');
    if (command.startsWith('cmd uimode night')) night = args[2] ?? night;
    if (program === 'am' && args.includes('enter')) isDemo = true;
    if (program === 'am' && args.includes('exit')) isDemo = false;
    return command === 'cmd uimode night' ? `Night mode: ${night}` : '';
  };
  const restore = saveScreen(shell);
  pinScreen(shell, () => {});
  shell('cmd uimode night no');
  assert.ok(isDemo);
  assert.deepEqual(
    ANIMATION_SCALES.map((key) => settings.get(key)),
    ['0', '0', '0'],
  );
  restore();
  assert.deepEqual([Object.fromEntries(settings), night, isDemo], [before, 'yes', false]);
});

test('android: a command that is stopped keeps no other setting from being put back', () => {
  let ran: string[] = [];
  const restore = saveScreen((command) => {
    ran.push(command);
    if (command.endsWith('command exit')) throw new Error('SIGINT'); // a second Ctrl+C reaches adb too
    return command === 'cmd uimode night' ? 'Night mode: no' : '1';
  });
  ran = [];
  restore();
  assert.deepEqual([ran.length, ran.at(-1)], [8, 'cmd uimode night no']);
});

test('android: the APKs of a variant, with any number of flavor dimensions', () => {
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
  assert.deepEqual(variantApks(root, 'debug'), [debug]);
  assert.deepEqual(variantApks(root, 'freeProdDebug'), [app]);
  assert.deepEqual(variantApks(root, 'freeProdDebugAndroidTest'), [tests]);
  assert.deepEqual(variantApks(root, 'release'), []);
  assert.deepEqual(variantApks(path.join(root, 'missing'), 'debug'), []);
});
