/* oxlint-disable typescript/no-unsafe-type-assertion */
// The CLI on the stories of an Android app, on a fake emulator or phone (fake-device.ts).

import assert from 'node:assert/strict';
import { spawnSync, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';

import type { JsonResult } from '../src/run-result.ts';
import {
  androidProject,
  assertPutBack,
  AVD,
  becomeApp,
  buildsOf,
  ends,
  fake,
  log,
  PHONE,
  SERIAL,
  signalWhen,
  storydiff,
} from './fake-device.ts';
import { descendants, gitIn, isRunning } from './helpers.ts';

describe('storydiff on an Android app', { concurrency: true, skip: process.platform === 'win32' }, () => {
  const ANDROID_APP = { gradlew: fake('gradlew'), 'app/src/Stories.kt': 'import dev.storydiff.Story\n', '.gitignore': 'build\n' };

  it('tests the app of each side on an emulator, over the app that is there', async () => {
    const dev = await androidProject({ running: true });
    becomeApp(dev, ANDROID_APP);
    const r = await storydiff(dev, ['--json']);
    assert.equal(r.status, 0, log(r));
    const json = JSON.parse(r.stdout) as JsonResult;
    assert.deepEqual([json.platform, json.devices?.map((d) => d.name)], ['android', [AVD]]);
    assert.deepEqual(json.totals, { changed: 1, added: 0, removed: 0, unchanged: 0 });
    assert.match(r.stderr, /Using the Android emulator Pixel_9_API_36/);
    assert.deepEqual(
      buildsOf(dev).map(([, args]) => args),
      Array.from({ length: 2 }, () => ':app:assembleDebug :app:assembleDebugAndroidTest --console=plain'),
    );
    assert.equal((await storydiff(dev, ['--no-cache'], { STORYDIFF_KEEP_APP: '1' })).status, 0);
    assert.doesNotMatch(dev.read('adb'), /uninstall|expo/, 'the data of the app stays');
    assertPutBack(dev, [SERIAL]);

    const clean = await storydiff(dev, ['--no-cache'], { STORYDIFF_KEEP_APP: 'false' });
    assert.equal(clean.status, 0, log(clean));
    assert.equal(dev.read('adb').match(/^uninstall com\.app$/gm)?.length, 2, 'before each side, when asked for');
    assert.doesNotMatch(dev.read('adb'), /logcat -c/, 'the log of the other apps');
  });

  it('shows every story as added, in a folder that the base does not have', async () => {
    const dev = await androidProject({ running: true });
    becomeApp(dev, ANDROID_APP);
    const app = path.join(dev.app, 'new');
    for (const name of ['gradlew', 'app', 'shot.png']) fs.cpSync(path.join(dev.app, name), path.join(app, name), { recursive: true });
    const r = await storydiff({ ...dev, app }, ['--json']);
    assert.equal(r.status, 0, log(r));
    const { totals, warnings } = JSON.parse(r.stdout) as JsonResult;
    assert.deepEqual(totals, { changed: 0, added: 1, removed: 0, unchanged: 0 });
    assert.match(
      warnings.join(),
      /^new\/ does not exist at [0-9a-f]{7}, so there is nothing to compare with: every story shows as added\.$/,
    );
    assert.equal(buildsOf(dev).length, 1, 'there is no base to build');
  });

  it('says that the base has no stories, also when it is in the cache', async () => {
    const dev = await androidProject({ running: true });
    becomeApp(dev, { ...ANDROID_APP, 'app/src/Stories.kt': '' });
    fs.writeFileSync(path.join(dev.app, 'app/src/Stories.kt'), ANDROID_APP['app/src/Stories.kt']);
    for (const isCached of [false, true]) {
      const r = await storydiff(dev, ['--json']);
      assert.equal(r.status, 0, log(r));
      assert.equal(r.stderr.includes('Reusing the cached screenshots'), isCached, log(r));
      const { totals, warnings } = JSON.parse(r.stdout) as JsonResult;
      assert.deepEqual(totals, { changed: 0, added: 1, removed: 0, unchanged: 0 });
      assert.match(warnings.join(), /^[0-9a-f]{7} has no stories: all of yours show as added\./);
    }
  });

  it('does not take the screenshots of one side for those of the other, whose app crashed', async () => {
    const dev = await androidProject({ running: true });
    becomeApp(dev, ANDROID_APP);
    const shot = path.join(dev.app, 'shot.png');
    const works = fs.readFileSync(shot);
    fs.writeFileSync(shot, '');
    gitIn(dev.app)('commit', '-q', '-am', 'crashes');
    fs.writeFileSync(shot, works);
    const r = await storydiff(dev, []);
    assert.equal(r.status, 1, log(r));
    assert.match(r.stderr, /wrote no manifest\.json[\s\S]*Capturing \w+ on the device failed/);
  });

  it('stops the app when it is stopped during the test, which would go on in the device', async () => {
    const dev = await androidProject({ running: true, hasEndlessTest: true });
    becomeApp(dev, ANDROID_APP);
    const isTesting = (): boolean => dev.read('adb').includes("'am' 'instrument'");
    const r = await storydiff(dev, [], {}, signalWhen(isTesting, 'SIGINT'));
    assert.equal(r.status, 130, log(r));
    assert.match(dev.read('adb'), /^shell am force-stop com\.app$/m);
    assertPutBack(dev, [SERIAL]);
  });

  it('ends the capture of a run that was killed, which would go on using the device, of React Native stories too', async (t) => {
    const app = await androidProject({ phone: true, hasEndlessTest: true });
    becomeApp(app, ANDROID_APP);
    for (const [dev, begun, ...args] of [
      [app, "'am' 'instrument'"],
      [await androidProject({ phone: true }), 'am force-stop', '--start-command', 'sleep 60'], // Metro is never ready
    ] as const) {
      const started = await new Promise<number[]>((resolve, reject) => {
        const kill = (child: ChildProcess) => (signal: NodeJS.Signals) => {
          resolve(descendants(child.pid!));
          child.kill(signal);
        };
        void storydiff(dev, ['--device', PHONE, ...args], {}, (child) =>
          signalWhen(() => dev.read('adb').includes(begun), 'SIGKILL')(child, { kill: kill(child) }),
        ).then((r) => reject(new Error(`it ended before the capture: ${log(r)}`))); // nothing, after it was killed
      });
      t.after(() => started.filter(isRunning).forEach((pid) => process.kill(pid, 'SIGKILL')));
      assert.ok(started.length > 0, 'it had started nothing');
      for (const pid of started)
        assert.ok(await ends(pid), `${begun}: ${spawnSync('ps', ['-o', 'command=', '-p', `${pid}`], { encoding: 'utf8' }).stdout}`);
    }
  });

  it('names the virtual devices for one that is not there', async () => {
    const dev = await androidProject();
    becomeApp(dev, ANDROID_APP);
    const r = await storydiff(dev, ['--device', 'iPhone 18 Pro Max']);
    assert.equal(r.status, 1, log(r));
    assert.match(
      r.stderr,
      /No Android virtual device is named "iPhone 18 Pro Max"\.\nThe Android virtual devices here .*\n {2}Pixel_9_API_36\n/,
    );
  });
});
