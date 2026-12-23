// A fake Expo app on a fake iOS simulator, for running the React Native capture script without
// Xcode (native-capture.test.ts):
//
//   node fake-expo.ts app        the start command: something on Metro's port (RCT_METRO_PORT) and
//                                the Storybook channel server (STORYBOOK_WS_PORT)
//   node fake-expo.ts xcrun …    `xcrun simctl …`: a shim named xcrun, first on PATH, runs this
//
// Both keep their state in the folder FAKE_EXPO_STATE. The test writes scenario.json there, and
// the screens: frames/<story id>__<appearance>.png, frames/crash.png (Expo Go's error page) and
// frames/home.png (before the app opens). These files record what happened:
//   launches     how often the app was opened
//   selections   one line per story selected: "<launch> <story id>"
//   screenshots  one line per screenshot: "<screen> <its --mask option>"
//
// For a run of the whole CLI, the test also writes devices.json (what `simctl list devices` prints)
// and ExpoGo.app/Info.plist (the Expo Go that is installed).
//
// Like React Native Storybook's channel server, this one answers every selected story with "ok"
// once the app is open, whatever the screen shows.

import fs from 'node:fs';
import http from 'node:http';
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
    fs.writeFileSync(file('launches'), String(launches() + 1));
    fs.rmSync(file('selected'), { force: true });
  } else if (command === 'ui' && rest[0] === 'appearance') {
    if (rest[1]) fs.writeFileSync(file('appearance'), rest[1]);
    else process.stdout.write(`${read('appearance') || 'light'}\n`);
  } else if (command === 'io' && rest[0] === 'screenshot') {
    fs.copyFileSync(path.join(state, 'frames', `${screen()}.png`), rest.at(-1)!);
    fs.appendFileSync(file('screenshots'), `${screen()} ${rest.find((a) => a.startsWith('--mask')) ?? ''}\n`);
  }
  // terminate, status_bar …: nothing to do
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
    http.createServer((_req, res) => res.end()),
    Number(process.env.RCT_METRO_PORT),
  );
  listen(
    http.createServer((req, res) => {
      const reply = (status: number, body: unknown): void => {
        res.writeHead(status, { 'content-type': 'application/json' });
        res.end(JSON.stringify(body));
      };
      if (req.method === 'GET' && req.url === '/index.json') {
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
        if (!launches() || (gone && storyId !== scenario.stories[0].id)) {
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
else throw new Error(`Usage: fake-expo.ts app | xcrun simctl …`);
