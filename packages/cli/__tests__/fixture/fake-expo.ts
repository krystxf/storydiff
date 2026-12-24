/* oxlint-disable typescript/no-unsafe-assignment */
// A fake Expo app on a fake iOS simulator or Android emulator, for running the React Native capture
// script without Xcode and the Android SDK (see ../fake-device.ts):
//
//   node fake-expo.ts app        the start command: something on Metro's port (RCT_METRO_PORT) and
//                                the Storybook channel server (STORYBOOK_WS_PORT)
//   node fake-expo.ts xcrun …    `xcrun simctl …`: a shim named xcrun, first on PATH, runs this
//   node fake-expo.ts adb|emulator …   the Android SDK's programs: shims in a fake SDK folder run this
//   node fake-expo.ts xcodebuild|gradlew|aapt2 …   what builds an iOS or an Android app (below)
//
// All keep their state in the folder FAKE_EXPO_STATE. The test writes scenario.json there, and
// the screens: frames/<story id>__<appearance>.png, frames/crash.png (Expo Go's error page) and
// frames/home.png (before the app opens). These files record what happened:
//   launches     how often the app was opened
//   selections   one line per story selected: "<launch> <story id>"
//   screenshots  one line per screenshot: "<screen> <its --mask option>"
//
// For a run of the whole CLI, the test also writes devices.json (what `simctl list devices` prints)
// and ExpoGo.app/Info.plist (the Expo Go that is installed). For Android it writes avds (the names of
// the virtual devices), settings.json (the emulator's global settings), expo-go (the version that is
// installed), running/<serial> (the name of a virtual device that runs already, or the model of a
// phone that is connected), unusable (lines of `adb devices` for devices it cannot use), crashes (the
// crash log of the device), accent (the color of its wallpaper), and api (the API level of an old
// Android). The file adb records every adb command, and manifests what Expo Go got from the URL it
// was opened with.
//
// An iOS or an Android app has one story, whose screenshot is the file shot.png in the app's folder; its
// build fails when there is none. The Android app crashes before it takes the screenshot when that file is
// empty. The file builds has a line for every build: "<folder> <arguments>". The folder app-files is what
// the Android app wrote on the device, which stays there until something removes it.
//
// Like React Native Storybook's channel server, this one answers every selected story with "ok"
// once the app is open, whatever the screen shows.

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';

export type FakeScenario = {
  stories: { id: string; title: string; name: string; importPath?: string }[];
  /**
   * When the screen shows frames/crash.png instead of the story: never, while the app is open for
   * the first time, every time, or in the first launch once story `crashAt` was selected.
   */
  crash: 'never' | 'first-launch' | 'always' | 'mid-first-launch';
  crashAt?: string;
  /** Once this story was selected, the channel server never again answers for any story but the first. */
  goneAt?: string;
  /** The story index is one of Storybook 6, which has no entries. */
  hasOldIndex?: boolean;
  /** What starting an Android emulator comes to: it boots (the default), it never gets there, or it stops with an error. */
  boot?: 'ok' | 'never' | 'fails';
  /** The emulator starts a process that other emulators share, which goes on after it: its id is in the file helper-pid. */
  hasSharedHelper?: boolean;
  /** The emulator's status bar never starts: what waits for it writes its process id to the file pinning-pid. */
  hasNoStatusBar?: boolean;
  /** The test of the Android app never ends. */
  hasEndlessTest?: boolean;
  /** A test of the iOS app that takes no screenshots fails. */
  hasFailingTest?: boolean;
  /** Android restarts the emulator's status bar when the app opens. */
  losesStatusBar?: boolean;
  /** The phone is not charging. */
  hasNoPower?: boolean;
  /** The lock screen is on, and asks for a PIN. */
  isLocked?: boolean;
};

const state = process.env.FAKE_EXPO_STATE ?? '';
const file = (name: string): string => path.join(state, name);
const read = (name: string): string => (fs.existsSync(file(name)) ? fs.readFileSync(file(name), 'utf8') : '');
const launches = (): number => Number(read('launches') || 0);
const scenario: FakeScenario = JSON.parse(read('scenario.json'));

function crashed(): boolean {
  const n = launches();
  switch (scenario.crash) {
    case 'always':
      return true;
    case 'first-launch':
      return n === 1;
    case 'mid-first-launch':
      return n === 1 && read('selections').split('\n').includes(`1 ${scenario.crashAt}`);
    case 'never':
      return false;
  }
}

/** The PNG on the screen now. */
function screen(): string {
  if (!launches()) return 'home';
  if (crashed()) return 'crash';
  const selected = read('selected');
  return selected ? `${selected}__${read('appearance') || 'light'}` : 'home';
}

function simctl(args: string[]): void {
  if (args[0] === 'list' && args[1] === 'devices') return void process.stdout.write(read('devices.json'));
  if (args[0] === 'get_app_container') return void process.stdout.write(`${file('ExpoGo.app')}\n`);
  const [command, , ...rest] = args; // the second argument is the UDID
  if (command === 'launch' || command === 'openurl') {
    launch();
  } else if (command === 'ui' && rest[0] === 'appearance') {
    if (rest[1]) fs.writeFileSync(file('appearance'), rest[1]);
    else process.stdout.write(`${read('appearance') || 'light'}\n`);
  } else if (command === 'io' && rest[0] === 'screenshot') {
    fs.copyFileSync(path.join(state, 'frames', `${screen()}.png`), rest.at(-1)!);
    fs.appendFileSync(file('screenshots'), `${screen()} ${rest.find((a) => a.startsWith('--mask')) ?? ''}\n`);
  }
  // terminate, status_bar …: nothing to do
}

function launch(): void {
  fs.writeFileSync(file('launches'), String(launches() + 1));
  fs.rmSync(file('selected'), { force: true });
}

const hang = (): void => void setInterval(() => {}, 1000);
const say = (text: string): void => void process.stdout.write(`${text}\n`);

/** A command line in the emulator's shell. */
function shell(command: string): void {
  if (command.includes('sys.boot_completed')) return scenario.boot === 'never' ? hang() : undefined;
  if (command.includes('until dumpsys')) {
    fs.writeFileSync(file(scenario.hasNoStatusBar ? 'pinning-pid' : 'demo-mode'), String(process.pid));
    return scenario.hasNoStatusBar ? hang() : undefined;
  }
  if (command.startsWith('dumpsys activity service')) return fs.existsSync(file('demo-mode')) ? say('isInDemoMode=true') : undefined;
  // It takes a moment, in which a second Ctrl+C arrives.
  if (command.endsWith('-e command exit')) return void setTimeout(() => fs.rmSync(file('demo-mode'), { force: true }), 100);
  const settings: Record<string, string> = JSON.parse(read('settings.json') || '{}');
  const [, action, key = '', value = ''] = /^settings (get|put|delete) global (\S+) ?(\S*)$/.exec(command) ?? [];
  if (action === 'get') return say(settings[key] ?? 'null');
  if (action === 'put') settings[key] = value;
  if (action === 'delete') delete settings[key];
  if (action) return fs.writeFileSync(file('settings.json'), JSON.stringify(settings));
  const [, night] = /^cmd uimode night ?(\w*)$/.exec(command) ?? [];
  if (night) return fs.writeFileSync(file('appearance'), night === 'yes' ? 'dark' : 'light');
  if (night === '') return say(`Night mode: ${read('appearance') === 'dark' ? 'yes' : 'no'}`);
  if (command.startsWith('am start ')) {
    if (scenario.losesStatusBar) fs.rmSync(file('demo-mode'));
    launch();
    const url = /'exp:(\S+)'/.exec(command)?.[1];
    return void fetch(`http:${url}`).then(async (res) => fs.appendFileSync(file('manifests'), `${await res.text()}\n`));
  }
  if (/^(pm clear|am force-stop) /.test(command)) return fs.rmSync(file('launches'), { force: true });
  if (command.includes('for key in ')) {
    const keys = [...command.matchAll(/for key in ([^;]+);/g)].flatMap(([, list = '']) => list.split(' '));
    const accent = command.includes('android:color/system_accent1_500') ? read('accent') : '';
    return say([accent, ...keys.map((name) => settings[name] ?? 'null')].join('\n'));
  }
  if (command === 'date +%s') return say('1700000000');
  if (command === 'wm density') return say(`Physical density: 420${read('density') && `\nOverride density: ${read('density')}`}`);
  if (command === 'getprop ro.build.version.release') return say(read('api') ? '11' : '16');
  if (command === 'dumpsys battery') return say(`  AC powered: false\n  USB powered: ${!scenario.hasNoPower}`);
  if (command === 'dumpsys trust') return say(` User "Owner" (id=0, flags=0x4c13) (current): deviceLocked=${scenario.isLocked ? 1 : 0}`);
  if (command === 'getprop ro.build.version.sdk') return say(read('api') || '36');
  if (command === 'dumpsys package host.exp.exponent' && read('expo-go')) return say(`    versionName=${read('expo-go')}`);
}

function adb(args: string[]): void {
  fs.appendFileSync(file('adb'), `${args.join(' ')}\n`);
  const serials = fs.existsSync(file('running')) ? fs.readdirSync(file('running')) : [];
  if (args[0] === 'devices') return say(['List of devices attached', ...serials.map((s) => `${s}\tdevice`), read('unusable')].join('\n'));
  if (args[0] !== '-s') return appOnDevice(args); // the capture of an Android app, which has ANDROID_SERIAL
  const [, serial, command, ...rest] = args; // -s <serial>
  if (rest.join(' ') === 'getprop ro.product.model') return say(read(`running/${serial}`));
  if (command === 'shell') return shell(rest.join(' '));
  if (command === 'wait-for-device') return shell(rest.slice(1).join(' '));
  if (command === 'emu' && rest[0] === 'avd') return say(`${read(`running/${serial}`)}\r\nOK\r`);
  if (command === 'emu' && rest[0] === 'kill') {
    fs.rmSync(file(`running/${serial}`));
    process.kill(Number(read('emulator-pid')));
  }
  if (command === 'uninstall') fs.rmSync(file('expo-go'));
  if (command === 'logcat') process.stdout.write(read('crashes'));
  if (command === 'install') fs.writeFileSync(file('expo-go'), fs.readFileSync(rest.at(-1) ?? ''));
  if (command === 'exec-out' && !rest.join(' ').endsWith(' 2>/dev/null')) process.stdout.write('[Warning] Multiple displays were found');
  if (command === 'exec-out') process.stdout.write(fs.readFileSync(path.join(state, 'frames', `${screen()}.png`)));
}

const APP_SHOT = 'button--primary__light.png';
const appManifest = (platform: string): string =>
  JSON.stringify([{ id: 'button--primary', title: 'Button', name: 'Primary', theme: 'light', platform, file: APP_SHOT }]);
/** Record a build of the app in this folder: its screenshot. */
function buildApp(args: string[]): Buffer {
  fs.appendFileSync(file('builds'), `${process.cwd()} ${args.join(' ')}\n`);
  return fs.readFileSync('shot.png');
}

function xcodebuild(args: string[]): void {
  if (args[0] === '-version') return say('Xcode 27.3');
  const shot = buildApp(args);
  const out = process.env.TEST_RUNNER_STORYDIFF_OUTPUT_DIR ?? '';
  fs.writeFileSync(path.join(out, APP_SHOT), shot);
  fs.writeFileSync(path.join(out, 'manifest.json'), appManifest('ios'));
  if (scenario.hasFailingTest) process.exitCode = 65;
}

/** The app's APK is its screenshot. */
function gradlew(args: string[]): void {
  const shot = buildApp(args);
  for (const [folder, variantName] of [
    ['debug', 'debug'],
    ['androidTest/debug', 'debugAndroidTest'],
  ] as const) {
    const apks = path.join('app/build/outputs/apk', folder);
    fs.mkdirSync(apks, { recursive: true });
    fs.writeFileSync(path.join(apks, `${variantName}.apk`), shot);
    fs.writeFileSync(
      path.join(apks, 'output-metadata.json'),
      JSON.stringify({ variantName, elements: [{ outputFile: `${variantName}.apk` }] }),
    );
  }
}

function appOnDevice([command, ...rest]: string[]): void {
  const asked = rest.join(' ');
  if (command === 'install') fs.copyFileSync(rest.at(-1) ?? '', file('app.apk'));
  if (asked === 'date +%s') say('1700000000');
  if (asked === 'pm list instrumentation') say('instrumentation:com.app.test/androidx.Runner (target=com.app)');
  if (asked.startsWith("'am' 'instrument'")) {
    if (scenario.hasEndlessTest) return hang();
    if (!read('app.apk')) return say('INSTRUMENTATION_ABORTED: System has crashed.');
    fs.mkdirSync(file('app-files'), { recursive: true });
    fs.copyFileSync(file('app.apk'), file(`app-files/${APP_SHOT}`));
    fs.writeFileSync(file('app-files/manifest.json'), appManifest('android'));
    say('OK (1 test)');
  }
  if (asked.endsWith(' rm -rf files/storydiff')) fs.rmSync(file('app-files'), { recursive: true, force: true });
  if (asked.endsWith(' ls files/storydiff') && fs.existsSync(file('app-files'))) say(fs.readdirSync(file('app-files')).join('\n'));
  if (asked.includes(' cat files/storydiff/')) process.stdout.write(fs.readFileSync(file(`app-files/${path.basename(asked)}`)));
}

function emulator(args: string[]): void {
  if (args[0] === '-list-avds') return say(`INFO    | Storing crashdata in: /tmp\n${read('avds')}`);
  if (scenario.boot === 'fails') {
    console.error('FATAL        | Not enough space to create userdata partition.');
    process.exit(1);
  }
  fs.writeFileSync(file('emulator-pid'), String(process.pid));
  fs.writeFileSync(file('emulator-args'), args.join(' '));
  if (scenario.hasSharedHelper) fs.writeFileSync(file('helper-pid'), String(spawn('sleep', ['600'], { stdio: 'inherit' }).pid));
  fs.mkdirSync(file('running'), { recursive: true });
  const valueOf = (option: string): string => args[args.indexOf(option) + 1] ?? '';
  fs.writeFileSync(file('running/emulator-5558'), valueOf('-avd'));
  net.connect(Number(valueOf('-report-console').replace('tcp:', '')), '127.0.0.1').end('5558');
  hang();
}

/**
 * Listen on a port that was free a moment ago. The passes run side by side, and a connection of another
 * one can have the port as its own for an instant: tried again then.
 */
function listen(server: http.Server, port: number): void {
  const giveUpAt = Date.now() + 5000;
  const listenNow = (): void => void server.listen(port, '127.0.0.1');
  server.on('error', (e: NodeJS.ErrnoException) => {
    if (e.code !== 'EADDRINUSE' || Date.now() > giveUpAt) throw e;
    setTimeout(listenNow, 50);
  });
  listenNow();
}

function app(): void {
  listen(
    http.createServer((_req, res) => res.end('{"launchAsset":{"key":"bundle"},"extra":{"scopeKey":"@anonymous/app"}}')),
    Number(process.env.RCT_METRO_PORT),
  );
  listen(
    http.createServer((req, res) => {
      const reply = (status: number, body: unknown): void => {
        res.writeHead(status, { 'content-type': 'application/json' });
        res.end(JSON.stringify(body));
      };
      if (req.method === 'GET' && req.url === '/index.json') {
        if (scenario.hasOldIndex) return reply(200, { v: 3, stories: {} });
        return reply(200, { entries: Object.fromEntries(scenario.stories.map((s) => [s.id, { ...s, type: 'story' }])) });
      }
      const id = req.url?.match(/^\/select-story-sync\/([^/]+)$/)?.[1];
      if (req.method === 'POST' && id) {
        const storyId = decodeURIComponent(id);
        const gone =
          scenario.goneAt &&
          read('selections')
            .split('\n')
            .some((l) => l.endsWith(` ${scenario.goneAt}`));
        if (!launches() || (gone && storyId !== scenario.stories[0]?.id)) {
          return reply(408, { success: false, error: `Story "${storyId}" did not render in time` });
        }
        fs.writeFileSync(file('selected'), storyId);
        fs.appendFileSync(file('selections'), `${launches()} ${storyId}\n`);
        return reply(200, { success: true, storyId });
      }
      reply(404, { error: 'Not found' });
    }),
    Number(process.env.STORYBOOK_WS_PORT),
  );
}

const [role, ...args] = process.argv.slice(2);
if (role === 'app') app();
else if (role === 'xcrun' && args[0] === 'simctl') simctl(args.slice(1));
else if (role === 'adb') adb(args);
else if (role === 'emulator') emulator(args);
else if (role === 'xcodebuild') xcodebuild(args);
else if (role === 'gradlew') gradlew(args);
else if (role === 'aapt2') say(args.at(-1)?.includes('AndroidTest') ? 'com.app.test' : 'com.app');
else throw new Error(`Usage: fake-expo.ts app | xcrun simctl … | adb … | emulator … | xcodebuild … | gradlew … | aapt2 …`);
