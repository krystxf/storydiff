// Whole runs of the iOS and the Android capture script, and of each action's device.ts, against fake
// tools (xcodebuild, xcrun, Gradle, adb and aapt2 as shell scripts): what they print, what they write,
// and how they fail.

import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';

import { STATUS_BAR_OVERRIDE } from '../scripts/simulators.ts';
import { tempDir } from './helpers.ts';

const ENTRY = { title: 'UI/Button', name: 'Primary', theme: 'light', file: 'button--primary__light.png' };
const manifest = (platform: string): string => JSON.stringify([{ id: 'button--primary', ...ENTRY, platform }]);
const PNG_BYTES = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0xff, 0x00]); // not text in any encoding

type App = { dir: string; out: string; bin: string };

function write(file: string, text: string | Buffer, mode = 0o644): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text, { mode });
}

function run(platform: 'ios' | 'android', app: App, args: string[], env: NodeJS.ProcessEnv) {
  const script = path.join(import.meta.dirname, `../../../actions/${platform}/scripts/capture.ts`);
  const res = spawnSync(
    process.execPath,
    ['--disable-warning=ExperimentalWarning', script, '--app-dir', app.dir, '--out', app.out, '--themes', 'light', ...args],
    { cwd: app.dir, encoding: 'utf8', env },
  );
  // Without what differs from run to run: the folders, and the time since the start.
  const plain = (text: string): string[] =>
    text
      .replaceAll(app.out, '<out>')
      .replaceAll(app.dir, '<app>')
      .replace(/\[\d+m\d\ds\]/g, '[time]')
      .split('\n');
  return { code: res.status, stdout: plain(res.stdout), stderr: plain(res.stderr) };
}

describe('the iOS capture', () => {
  /** An app with a story, and an xcodebuild that runs `script`. */
  function iosApp(script: string): App {
    const app = { dir: fs.realpathSync(tempDir()), out: tempDir(), bin: tempDir() };
    write(path.join(app.dir, 'App/Stories.swift'), 'import Storydiff\n');
    fs.mkdirSync(path.join(app.dir, 'App.xcodeproj'));
    if (script) write(path.join(app.bin, 'xcodebuild'), `#!/bin/sh\nPATH=/usr/bin:/bin\n${script}\n`, 0o755);
    write(path.join(app.bin, 'shot.png'), PNG_BYTES);
    return app;
  }
  const capture = (app: App, scheme = ['--scheme', 'App']) =>
    run('ios', app, ['--device-id', 'UDID', ...scheme], { PATH: app.bin, STORYDIFF_DERIVED_DATA: '/derived', KEPT: 'kept' });
  const COMMAND = [
    'Stories found (e.g. App/Stories.swift). Running, in .:',
    `  TEST_RUNNER_STORYDIFF_OUTPUT_DIR='<out>' TEST_RUNNER_STORYDIFF_THEMES=light TEST_RUNNER_STORYDIFF_IGNORE_STORY_NAMES='All Variants' \\`,
    `  xcodebuild test -project App.xcodeproj -scheme App -destination 'platform=iOS Simulator,id=UDID' -derivedDataPath /derived -resultBundlePath '<out>/result.xcresult' -parallel-testing-enabled NO`,
    '  full output: <out>/xcodebuild.log',
  ].map((line) => line.replace(/'(<out>[^']*)'/, '$1'));

  it('sums up what xcodebuild says, and keeps all of it in the log', () => {
    const app = iosApp(`
printf 'Resolve Package Graph\\nSwiftCompile normal\\nCompileC x\\nTesting started\\r\\n'
printf '\\033[1mstorydiff\\033[0m 1/1\\nTest case "x"\\n'
printf "Test case 'AppTests/StorydiffTests' passed\\n** TEST SUCCEEDED **"
echo "$KEPT $NSUnbufferedIO $TEST_RUNNER_STORYDIFF_THEMES $PWD" >&2
cp "$(dirname "$0")/shot.png" "$TEST_RUNNER_STORYDIFF_OUTPUT_DIR/${ENTRY.file}"
echo '${manifest('ios')}' > "$TEST_RUNNER_STORYDIFF_OUTPUT_DIR/manifest.json"`);
    write(path.join(app.out, 'stale.png'), '');
    const res = capture(app);
    assert.deepEqual(res, {
      code: 0,
      stdout: [
        ...COMMAND,
        '  [time] Resolving Swift packages…',
        '  [time] Building…',
        '  [time] Running the test…',
        '  [time] storydiff 1/1',
        "  [time] Test case 'AppTests/StorydiffTests' passed",
        '  [time] ** TEST SUCCEEDED **',
        '  [time] xcodebuild exited with code 0',
        'Captured 1/1 iOS screenshots (themes: light), 0 failed -> <out>',
        '',
      ],
      stderr: [''],
    });
    assert.deepEqual(fs.readdirSync(app.out).sort(), [ENTRY.file, 'manifest.json', 'xcodebuild.log']);
    const log = fs.readFileSync(path.join(app.out, 'xcodebuild.log'), 'utf8');
    assert.ok(log.includes('CompileC x\nTesting started\r\n\u001B[1mstorydiff\u001B[0m 1/1\n'), log);
    assert.ok(log.includes(`kept YES light ${app.dir}\n`), log);
  });

  it('tests the scheme with the name of the project when it is given none', () => {
    assert.match(capture(iosApp('exit 1'), []).stdout.join('\n'), /xcodebuild test -project App\.xcodeproj -scheme App /);
  });

  it('finds no stories in the Swift packages that a build has cloned into the app folder', () => {
    const app = iosApp('exit 1');
    fs.rmSync(path.join(app.dir, 'App/Stories.swift'));
    write(path.join(app.dir, 'SourcePackages/checkouts/storydiff/StoryIDTests.swift'), '@testable import Storydiff\n');
    assert.equal(capture(app).code, 0);
    assert.equal(fs.readFileSync(path.join(app.out, 'manifest.json'), 'utf8'), '[]');
  });

  it('names what failed, with the end of the log', () => {
    const res = capture(
      iosApp(`echo 'a.swift:1: error: no such module'; echo 'a.swift:1: error: no such module'
echo 'Testing failed:'; echo '	App.swift: no such module'; echo '** TEST FAILED **'; exit 65`),
    );
    assert.equal(res.code, 1);
    assert.deepEqual(res.stdout.slice(COMMAND.length), [
      '  [time] ✗ a.swift:1: error: no such module',
      '  [time] Testing failed:',
      '  [time]   App.swift: no such module',
      '  [time] ** TEST FAILED **',
      '  [time] xcodebuild exited with code 65',
      '',
    ]);
    assert.deepEqual(res.stderr, [
      '✗ xcodebuild test failed (exit code 65).',
      '✗ The test wrote no manifest.json to <out>. Check that the App scheme runs a test that calls StoryCapture.run().',
      '--- last lines of <out>/xcodebuild.log ---',
      'a.swift:1: error: no such module',
      'a.swift:1: error: no such module',
      'Testing failed:',
      '\tApp.swift: no such module',
      '** TEST FAILED **',
      '',
      '---',
      'Full xcodebuild output: <out>/xcodebuild.log',
      '',
    ]);
  });

  it('says that it needs Xcode where there is none', () => {
    const res = capture(iosApp(''));
    assert.equal(res.code, 1);
    assert.equal(res.stderr[0], 'Cannot run xcodebuild (spawn xcodebuild ENOENT). Capture needs macOS with Xcode.');
    assert.equal(res.stderr[1], '✗ xcodebuild test failed (exit code 127).');
  });

  it('stops xcodebuild when it is stopped', async () => {
    const app = iosApp(`trap 'echo stopped > "$0.log"; exit 1' TERM
echo 'Testing started'; while :; do sleep 0.1; done`);
    const script = path.join(import.meta.dirname, '../../../actions/ios/scripts/capture.ts');
    const args = ['--app-dir', app.dir, '--out', app.out, '--device-id', 'UDID', '--scheme', 'App'];
    const capturing = spawn(process.execPath, [script, ...args], { env: { PATH: app.bin }, stdio: ['ignore', 'pipe', 'ignore'] });
    for await (const chunk of capturing.stdout.setEncoding('utf8')) {
      if (String(chunk).includes('Running the test…')) capturing.kill('SIGTERM');
    }
    if (capturing.exitCode === null) await once(capturing, 'exit');
    assert.equal(capturing.exitCode, 143);
    assert.equal(fs.readFileSync(path.join(app.bin, 'xcodebuild.log'), 'utf8'), 'stopped\n');
  });

  it('counts an xcodebuild that a signal ended as failed', () => {
    const res = capture(iosApp('kill -9 $$'));
    assert.equal(res.code, 1);
    assert.equal(res.stderr[0], '✗ xcodebuild test failed (exit code 128).');
  });
});

describe('the Android capture', () => {
  /** An app with a story, whose Gradle runs `gradle` after it has built the APKs, on a device that runs `adb` before the usual. */
  function androidApp(gradle = '', adb = ''): App {
    const app = { dir: fs.realpathSync(tempDir()), out: tempDir(), bin: tempDir() };
    write(path.join(app.dir, 'app/src/Stories.kt'), 'import dev.storydiff.Story\n');
    write(
      path.join(app.dir, 'gradlew'),
      `#!/bin/sh\n${gradle || "echo '> Task :app:compileDebugKotlin UP-TO-DATE'; echo 'BUILD SUCCESSFUL in 1s'"}\n`,
      0o755,
    );
    for (const [folder, variantName, apk] of [
      ['debug', 'debug', 'app-debug.apk'],
      ['androidTest/debug', 'debugAndroidTest', 'app-debug-androidTest.apk'],
    ] as const) {
      const metadata = JSON.stringify({ variantName, elements: [{ outputFile: apk }] });
      write(path.join(app.dir, 'app/build/outputs/apk', folder, 'output-metadata.json'), metadata);
    }
    const sdk = path.join(app.bin, 'sdk');
    write(path.join(sdk, 'build-tools/.DS_Store'), '');
    write(path.join(sdk, 'build-tools/9.0.0/aapt2'), '#!/bin/sh\nexit 1\n', 0o755);
    write(
      path.join(sdk, 'build-tools/36.0.0/aapt2'),
      `#!/bin/sh\ncase "$3" in *androidTest.apk) echo com.app.test ;; *) echo com.app ;; esac\n`,
      0o755,
    );
    write(
      path.join(sdk, 'platform-tools/adb'),
      `#!/bin/sh
echo "$*" >> '${app.bin}/adb.log'
${adb}
case "$*" in
  uninstall*) echo 'Unknown package' >&2; exit 1 ;;
  'shell pm list instrumentation') echo 'instrumentation:com.app.test/androidx.Runner (target=com.app)' ;;
  "shell 'am' 'instrument'"*) printf 'Storydiff: 1/1\\r\\nOK (1 test)\\r\\n' ;;
  *' ls files/storydiff') printf '${ENTRY.file}\\r\\nmanifest.json\\r\\nother.txt\\r\\n' ;;
  *' cat files/storydiff/manifest.json') echo '${manifest('android')}' ;;
  *' cat files/storydiff/'*.png) cat '${app.bin}/shot.png' ;;
  'logcat -d') cat '${app.bin}/shot.png' ;;
esac
`,
      0o755,
    );
    write(path.join(app.bin, 'shot.png'), PNG_BYTES);
    return app;
  }
  const capture = (app: App, env: NodeJS.ProcessEnv = {}) =>
    run('android', app, ['--test', 'com.app.StoryTest'], { PATH: '/usr/bin:/bin', ANDROID_HOME: path.join(app.bin, 'sdk'), ...env });

  it('builds, installs and runs the test, and copies its screenshots byte for byte', () => {
    const app = androidApp();
    const res = capture(app);
    assert.deepEqual(res, {
      code: 0,
      stdout: [
        'Stories found (e.g. app/src/Stories.kt). Running, in .:',
        '  ./gradlew :app:assembleDebug :app:assembleDebugAndroidTest --console=plain',
        '  full output: <out>/gradle.log',
        '  [time] > Task :app:compileDebugKotlin (UP-TO-DATE)',
        '  [time] BUILD SUCCESSFUL in 1s',
        '  [time] Installing app-debug.apk and app-debug-androidTest.apk on the device…',
        "  [time] Running: adb shell am instrument -w -e class com.app.StoryTest -e storydiffThemes light -e storydiffIgnoreStoryNames 'All Variants' com.app.test/androidx.Runner",
        '  [time]   full output: <out>/instrument.log',
        '  [time] Storydiff: 1/1',
        '  [time] OK (1 test)',
        'Captured 1/1 Android screenshots (themes: light), 0 failed -> <out>',
        '',
      ],
      stderr: ['Unknown package', 'Unknown package', ''],
    });
    assert.deepEqual(fs.readdirSync(app.out).sort(), [ENTRY.file, 'gradle.log', 'instrument.log', 'logcat.txt', 'manifest.json']);
    for (const file of [ENTRY.file, 'logcat.txt']) assert.deepEqual(fs.readFileSync(path.join(app.out, file)), PNG_BYTES, file);
    const apk = path.join(app.dir, 'app/build/outputs/apk');
    assert.deepEqual(fs.readFileSync(path.join(app.bin, 'adb.log'), 'utf8').split('\n').slice(0, 7), [
      'uninstall com.app.test',
      'uninstall com.app',
      `install -r -t -d ${apk}/debug/app-debug.apk`,
      `install -r -t -d ${apk}/androidTest/debug/app-debug-androidTest.apk`,
      'shell pm list instrumentation',
      'shell run-as com.app rm -rf files/storydiff',
      'logcat -c',
    ]);
  });

  it('with STORYDIFF_KEEP_APP installs over the app that is there, and saves its part of the log only', () => {
    const answers = `'shell date +%s') echo 1700000000 ;; *' id -u') echo 10214 ;; 'logcat -d -T 1700000000.0 --uid=10214') echo ours ;;`;
    const app = androidApp('', `case "$*" in ${answers} esac`);
    assert.equal(capture(app, { STORYDIFF_KEEP_APP: 'true' }).code, 0);
    const commands = fs.readFileSync(path.join(app.bin, 'adb.log'), 'utf8');
    assert.match(commands, /^install -r .*app-debug\.apk\ninstall -r /);
    assert.doesNotMatch(commands, /logcat -c/);
    assert.equal(fs.readFileSync(path.join(app.out, 'logcat.txt'), 'utf8'), 'ours\n');
  });

  it('stops when Gradle fails, and says what went wrong', () => {
    const app = androidApp(`echo '* What went wrong:'; echo 'No SDK'; echo; echo 'e: a.kt: broken'; echo 'BUILD FAILED in 1s' >&2; exit 1`);
    const res = capture(app);
    assert.equal(res.code, 1);
    const said = res.stdout.slice(3).join('\n');
    for (const line of ['* What went wrong:', '  No SDK', '✗ e: a.kt: broken', 'BUILD FAILED in 1s'])
      assert.ok(said.includes(`[time] ${line}`), said);
    assert.deepEqual(res.stderr.slice(0, 2), ['✗ Gradle failed (exit code 1).', '--- last lines of <out>/gradle.log ---']);
    assert.equal(res.stderr.at(-2), 'Full output: <out>/gradle.log');
    assert.ok(!fs.existsSync(path.join(app.bin, 'adb.log')), 'nothing was installed');
  });

  it('says why an APK could not be installed, and why the screenshots could not be read', () => {
    const install = capture(androidApp('', 'case "$1" in install) echo INSTALL_FAILED_OLDER_SDK >&2; exit 1 ;; esac'));
    assert.equal(install.code, 1);
    assert.ok(install.stderr.includes('adb install app-debug.apk failed: INSTALL_FAILED_OLDER_SDK'), install.stderr.join('\n'));
    const list = capture(androidApp('', `case "$*" in *' ls '*) echo 'run-as: package not debuggable'; exit 1 ;; esac`));
    assert.equal(list.code, 1);
    const said = list.stderr.join('\n');
    assert.match(
      said,
      /^Couldn't list files\/storydiff of com\.app \(run-as: package not debuggable\)\. run-as needs a debuggable variant/m,
    );
    assert.match(said, /✗ The test wrote no manifest\.json\. Check that com\.app\.StoryTest include a test/);
    assert.match(said, /✗ Capture failed\.\n--- last lines of <out>\/instrument\.log ---\nStorydiff: 1\/1/);
  });
});

describe('device.ts', () => {
  const runtime = 'com.apple.CoreSimulator.SimRuntime.iOS-';
  const devices = {
    [`${runtime}18-2`]: [
      { udid: 'OLD', name: 'iPhone 16', state: 'Shutdown' },
      { udid: 'PAD', name: 'iPad', state: 'Booted' },
      { udid: 'BOOTED', name: 'iPhone 16 Pro', state: 'Booted' },
    ],
    [`${runtime}27-1`]: [{ udid: 'NEW', name: 'iPhone 18', state: 'Shutdown' }],
  };
  /** Run it with a tool named `tool` that records its arguments, says something on stderr, and runs `script`. */
  function device(action: string, tool: string, script: string, args: string[], env: NodeJS.ProcessEnv = {}) {
    const bin = tempDir();
    const log = path.join(bin, 'log');
    for (const name of [tool, 'open']) write(path.join(bin, name), `#!/bin/sh\necho "${name} $*" >> '${log}'\n${script}\n`, 0o755);
    const file = path.join(import.meta.dirname, `../../../actions/${action}/scripts/device.ts`);
    const res = spawnSync(process.execPath, ['--disable-warning=ExperimentalWarning', file, ...args], {
      encoding: 'utf8',
      env: { PATH: `${bin}:/usr/bin:/bin`, ...env },
    });
    const calls = fs.readFileSync(log, 'utf8').trim().split('\n');
    return { code: res.status, stdout: res.stdout, stderr: res.stderr.trim().split('\n'), calls };
  }
  const xcrun = `case "$*" in
  'simctl list'*) echo '${JSON.stringify({ devices })}' ;;
  *show-sdk-version) echo 18.5 ;;
  *bootstatus*) echo 'Monitoring boot status' >&2 ;;
esac`;

  it('ios: boots the first iPhone that the selected Xcode can test on', () => {
    const { calls, ...res } = device('ios', 'xcrun', xcrun, []);
    assert.deepEqual(res, {
      code: 0,
      stdout: 'OLD\n',
      stderr: ['Booting iPhone 16 (iOS 18.2, OLD), Xcode iOS SDK 18.5…', 'Monitoring boot status', 'Using iPhone 16 (OLD)'],
    });
    assert.deepEqual(calls.slice(2), [
      'xcrun simctl bootstatus OLD -b',
      `xcrun simctl status_bar OLD override ${STATUS_BAR_OVERRIDE.join(' ')}`,
    ]);
  });

  it('ios: says which simulators there are for a name it cannot use', () => {
    const newer = device('ios', 'xcrun', xcrun, ['--device', 'iPhone 18']);
    assert.deepEqual([newer.code, newer.stdout], [1, '']);
    assert.match(newer.stderr.join(), /^"iPhone 18" is only available on runtimes newer than .* iOS 18\.5 SDK \(e\.g\. iOS 27\.1\)/);
    const none = device('ios', 'xcrun', xcrun, ['--device', 'iPhone 1']);
    assert.deepEqual(none.stderr, [
      'No available simulator named "iPhone 1" for the iOS 18.5 SDK. Available: iPhone 16, iPad, iPhone 16 Pro',
    ]);
    const broken = device('ios', 'xcrun', 'echo "no developer tools" >&2; exit 72', []);
    assert.deepEqual([broken.code, broken.stdout], [1, '']);
    assert.match(broken.stderr.join(), /no developer tools/);
  });

  it('react-native: prefers an iPhone that runs, opens its window, and lets links open Expo Go', () => {
    const { calls, ...res } = device('react-native', 'xcrun', xcrun, ['--platform', 'ios']);
    assert.deepEqual(res, { code: 0, stdout: 'BOOTED\n', stderr: ['Monitoring boot status', 'Using iPhone 16 Pro (BOOTED)'] });
    assert.deepEqual(calls.slice(1, 4), [
      'xcrun simctl bootstatus BOOTED -b',
      'open -g -b com.apple.iphonesimulator --args -CurrentDeviceUDID BOOTED',
      'xcrun simctl spawn BOOTED defaults write com.apple.launchservices.schemeapproval com.apple.CoreSimulator.CoreSimulatorBridge-->exp -string host.exp.Exponent',
    ]);
    const other = device('react-native', 'xcrun', xcrun, ['--platform', 'ios', '--device', 'iPhone 18']);
    assert.equal(other.stdout, 'NEW\n');
    assert.deepEqual(other.stderr.slice(0, 1), ['Booting iPhone 18 (iOS-27-1, NEW)…']);
    assert.equal(other.calls[1], 'xcrun simctl boot NEW');
  });

  it('android: waits for the only device, and refuses to choose between two', () => {
    const adb = (serials: string): string => `case "$*" in
  devices) printf 'List of devices attached\\n${serials}' ;;
  *boot_completed) echo 1 ;;
  *ro.product.model) echo Pixel ;;
  *version.release) echo 16 ;;
  *version.sdk) echo 36 ;;
esac`;
    const one = device('android', 'adb', adb('emulator-5554\\tdevice\\n'), []);
    assert.deepEqual([one.code, one.stdout], [0, 'emulator-5554\n']);
    assert.deepEqual(one.stderr, ['Waiting for emulator-5554 to boot…', 'Using emulator-5554 (Pixel, Android 16, API 36)']);
    assert.ok(one.calls.includes('adb -s emulator-5554 shell settings put global window_animation_scale 0'));
    const two = device('android', 'adb', adb('a\\tdevice\\nb\\tdevice\\n'), []);
    assert.deepEqual([two.code, two.stdout], [1, '']);
    assert.deepEqual(two.stderr, ['Several Android devices are connected (a, b): set ANDROID_SERIAL to the one to capture on.']);
  });
});
