/* oxlint-disable typescript/no-unsafe-type-assertion */
// The CLI on the stories of a React Native app, on a fake Android phone (fake-device.ts), which is the
// user's own: what it leaves alone there, puts back and refuses.

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';

import { androidProject, assertPutBack, log, MODEL, PHONE, SERIAL, SETTINGS, signalWhen, stories, storydiff } from './fake-device.ts';

describe('storydiff on a fake Android phone', { concurrency: true, skip: process.platform === 'win32' }, () => {
  it('captures both sides, and keeps the data of Expo Go and the settings', async () => {
    const dev = await androidProject({ running: true, phone: true });
    const r = await storydiff(dev, ['--device', PHONE, '--json']);
    assert.equal(r.status, 0, log(r));
    const json = JSON.parse(r.stdout) as { devices: unknown; totals: unknown };
    assert.deepEqual(json.devices, [{ name: MODEL, os: 'Android 16', udid: PHONE, scale: 2.625 }]);
    assert.deepEqual(json.totals, { changed: 0, added: 0, removed: 0, unchanged: stories.length });
    assert.match(r.stderr, /Changing the screen settings of SM-S931B until the end of the run\. Keep it connected, and do not use it\./);
    assert.match(
      r.stderr,
      /If storydiff is killed .*\n {2}\S+\/platform-tools\/adb -s R\w+ shell "am broadcast .*; cmd uimode night \w+"\n/,
    );
    assert.doesNotMatch(dev.read('adb'), /pm clear|pm grant|uninstall|emu kill|cmd statusbar/);
    assert.match(dev.read('adb'), /am force-stop host\.exp\.exponent/);
    const manifests = dev
      .read('manifests')
      .trim()
      .split('\n')
      .map((text) => JSON.parse(text) as Record<string, Record<string, string>>);
    for (const names of [manifests.map((m) => m.launchAsset?.key), manifests.map((m) => m.extra?.scopeKey)]) {
      assert.deepEqual(
        [names.length, new Set([...names, 'bundle', '@anonymous/app']).size],
        [2, 4],
        'a bundle and a storage for each side',
      );
    }
    assertPutBack(dev, [PHONE, SERIAL]);
  });

  it('takes the base again when its Expo Go was updated, or its language or wallpaper changed', async () => {
    const dev = await androidProject({ phone: true });
    const isReused = async (): Promise<boolean> => {
      const r = await storydiff(dev, ['--device', PHONE]);
      assert.equal(r.status, 0, log(r));
      return /Reusing the cached/.test(r.stdout);
    };
    assert.deepEqual([await isReused(), await isReused()], [false, true]);
    for (const [name, text] of [
      ['expo-go', '58.0.12'],
      ['settings.json', JSON.stringify({ ...SETTINGS, system_locales: 'cs-CZ' })],
      ['accent', '#ff6076ac'],
    ] as const) {
      fs.writeFileSync(path.join(dev.state, name), text);
      assert.equal(await isReused(), false, name);
    }
  });

  it('is put back when the run is stopped, with the ports it was given', async () => {
    const dev = await androidProject({ phone: true });
    const r = await storydiff(
      dev,
      ['--device', PHONE],
      {},
      signalWhen(() => dev.read('selections') !== '', 'SIGINT'),
    );
    assert.equal(r.status, 130, log(r));
    const ports = [...dev.read('adb').matchAll(/ reverse tcp:(\d+) /g)].map((m) => m[1]);
    assert.equal(ports.length, 3, 'the channel, Metro and the manifest');
    for (const port of ports) assert.ok(dev.read('adb').includes(`reverse --remove tcp:${port}\n`), port);
    assertPutBack(dev, [PHONE]);
  });

  it('is refused when it has not allowed USB debugging, or has no power', async () => {
    const dev = await androidProject();
    fs.writeFileSync(path.join(dev.state, 'unusable'), `${PHONE}\tunauthorized\n`);
    const r = await storydiff(dev, ['--device', PHONE]);
    assert.equal(r.status, 1, log(r));
    assert.match(r.stderr, /^storydiff: R58M123 is connected, but adb cannot use it \(unauthorized\)\. Unlock it, allow USB debugging/m);

    const s = await storydiff(await androidProject({ phone: true, hasNoPower: true }), ['--device', PHONE]);
    assert.equal(s.status, 1, log(s));
    assert.match(s.stderr, /SM-S931B has no power, so its screen would turn off/);
  });

  it('is refused when its lock screen would be in the screenshots, or when it has another Expo Go', async () => {
    const locked = await androidProject({ phone: true, isLocked: true });
    const r = await storydiff(locked, ['--device', PHONE]);
    assert.equal(r.status, 1, log(r));
    assert.match(r.stderr, /SM-S931B is locked, and its lock screen covers the stories\. Unlock it/);
    assertPutBack(locked, [PHONE]);

    const old = await androidProject({ phone: true });
    fs.writeFileSync(path.join(old.state, 'expo-go'), '57.0.1');
    const s = await storydiff(old, ['--device', PHONE]);
    assert.equal(s.status, 1, log(s));
    assert.match(s.stderr, /The phone has Expo Go 57\.0\.1, .* storydiff does not replace it, because that deletes its data/);
    assert.equal(old.read('expo-go'), '57.0.1');
    assertPutBack(old, [PHONE]);
  });
});
