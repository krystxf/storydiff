// Screenshot every React Native Storybook story (per appearance) on a prepared device.
//
//   node capture.ts --platform ios|android --device-id <udid|serial> --out <dir>
//                    [--themes light,dark] [--app-dir .] [--config-path .rnstorybook]
//
// Env: STORYDIFF_START_COMMAND  starts Metro and opens the app on the device
//                         (default: npx expo start --<platform> --localhost --no-dev --minify)
//      STORYDIFF_WS_PORT        Storybook channel server port (default 7007); Metro gets a free port
//                         through RCT_METRO_PORT
//      STORYDIFF_SCREENSHOT_MASK  iOS: `simctl io screenshot --mask` (ignored, alpha or black; default: black)
//      STORYDIFF_A11Y           false: skip the accessibility checks (see storyA11y)
//      STORYDIFF_SCREEN_SCALE   screenshot pixels per point, for the accessibility checks (default:
//                         the screenshot's width over the app's root view, as the app reports it)
//      STORYDIFF_READY_TIMEOUT  seconds to wait for Metro + the app to come up (default 600)
//      STORYDIFF_APP_URL        open the app on this URL once Metro listens ("{port}" is Metro's port),
//                         for a start command that does not open it (the storydiff CLI: Expo CLI
//                         would pick the simulator itself)
//      STORYDIFF_IGNORE_STORY_NAMES
//      STORYDIFF_SAME_SCREEN_CHECK  false: never stop a capture whose stories all look the same
//                         (see "The app stopped rendering" below)
//      STORYDIFF_CHANGE_TIMEOUT_MS  how long to wait for the screen to move off the previous story
//                         (default 6000; the tests shorten it)
//
// The start command runs with STORYBOOK_ENABLED=true (Metro swaps the app entry for Storybook),
// STORYBOOK_DISABLE_UI=true (the story renders alone, without the on-device sidebar) and the
// Storybook channel server on 127.0.0.1:STORYDIFF_WS_PORT. The app connects to that server, which
// lists stories (GET /index.json) and switches them (POST /select-story-sync/:id, answered once
// the story rendered). Each "theme" is the device appearance (light/dark).
//
// The app stopped rendering: the channel server answers for a story once Storybook's preview took
// it, also when the screen shows Expo Go's error page instead. So when several stories in a row get
// the same screenshot, or the pass ends, the app is asked for another story (see native-core's
// same-screen.ts); if the screen does not move for it either, the app is reopened and those stories
// are captured again, and the second time the capture fails, with the screen in
// <out>/stuck-screen.png.
//
// Writes <out>/<safeId(storyId)>__<theme>.png, <out>/manifest.json (with each story's accessibility
// results), <out>/a11y.json (whether the checks ran, and why not), <out>/metro.log (plus
// <out>/failure.png, the device screen, and any Expo Go crash logs as <out>/crash-*, when the
// capture fails). A failed capture writes no manifest.json.

import { execFile, spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { promisify, stripVTControlCharacters } from 'node:util';

import { nativeA11yRun } from '../../../packages/cli/src/native-a11y/story.ts';
import { storyFiles } from '../../../packages/cli/src/story-file.ts';
import { adbExecutable } from '../../../packages/native-core/scripts/android.ts';
import { parseThemes, THEMES } from '../../../packages/native-core/scripts/capture-common.ts';
import {
  listStories,
  ensureDir,
  safeId,
  scriptArgs,
  isPlatform,
  readPng,
  type A11yResults,
  type ManifestEntry,
  type Story,
  type StorybookIndex,
} from '../../../packages/native-core/scripts/lib.ts';
import {
  appearanceUnchanged,
  sameScreenCheck,
  storyList,
  stuckScreenMessage,
  STUCK_SCREEN_FILE,
} from '../../../packages/native-core/scripts/same-screen.ts';

const run = promisify(execFile);
/** Reopen the app when no story rendered this long after the start command opened it. */
const RELAUNCH_AFTER_MS = 180_000;
const MAX_RELAUNCHES = 3;
/** Reopens per pass after the app stopped answering mid-capture (e.g. Expo Go crashed). */
const MAX_RECOVERIES = 3;
/**
 * Stop the pass after this many stories in a row did not render with no reopen left: each would
 * still take about 19 s of retries, and the app is gone.
 */
const MAX_LOST_IN_A_ROW = 2;
/** A slow simulator can time out opening the app; then try again this soon. */
const REOPEN_RETRY_MS = 30_000;
const startedAt = Date.now();
/** How long to wait for the screen to move off the previous story (two stories may look alike). */
const CHANGE_TIMEOUT_MS = Number(process.env.STORYDIFF_CHANGE_TIMEOUT_MS) || 6000;

const USAGE =
  'Usage: capture.ts --platform ios|android --device-id <udid|serial> --out <dir> [--themes light,dark] [--app-dir .] [--config-path .rnstorybook]';
const args = scriptArgs(
  {
    platform: { type: 'string' },
    'device-id': { type: 'string' },
    out: { type: 'string' },
    themes: { type: 'string' },
    'app-dir': { type: 'string' },
    'config-path': { type: 'string' },
  },
  USAGE,
);
const platform = args.platform;
const deviceId = args['device-id'] ?? '';
const outDir = args.out ?? '';
/** The Expo app's folder: Metro starts there, and configPath is relative to it. */
const appDir = args['app-dir'] || '.';
const configPath = args['config-path'] || '.rnstorybook';
const wsPort = parseInt(process.env.STORYDIFF_WS_PORT || '7007', 10);
const readyTimeout = process.env.STORYDIFF_READY_TIMEOUT?.trim() || '600';
const readyTimeoutMs = Number(readyTimeout) * 1000;

if (!isPlatform(platform) || !deviceId || !outDir) {
  console.error(USAGE);
  process.exit(1);
}
// parseInt read "10m" as 10 s, and a word as NaN: no timeout at all.
if (!/^\d+$/.test(readyTimeout) || !readyTimeoutMs) {
  console.error(`STORYDIFF_READY_TIMEOUT (the ready-timeout input) must be a number of seconds, like 600, not "${readyTimeout}".`);
  process.exit(1);
}
let themes: ReturnType<typeof parseThemes>;
try {
  themes = parseThemes(args.themes); // device appearances
} catch (e) {
  console.error((e as Error).message);
  process.exit(1);
}
const startCommand = process.env.STORYDIFF_START_COMMAND || `npx expo start --${platform} --localhost --no-dev --minify`;

/** The few device operations capture needs, per platform. */
type Driver = {
  /** Called before Metro starts. */
  prepare(): Promise<void>;
  /** Stop the app and drop anything that would let it skip loading this pass's bundle. */
  resetApp(): Promise<void>;
  stopApp(): Promise<void>;
  /** Open the app on a URL (the one the start command opened it with). */
  openUrl(url: string): Promise<void>;
  screenshot(): Promise<Buffer>;
  /** Copy the app's crash logs written since `since` (ms) into `dir`; returns the files. */
  saveCrashLogs(dir: string, since: number): Promise<string[]>;
  getAppearance(): Promise<string>;
  setAppearance(theme: string): Promise<void>;
};

function iosDriver(udid: string): Driver {
  const simctl = (...a: string[]) => run('xcrun', ['simctl', ...a], { encoding: 'utf8' });
  const shotFile = path.join(outDir, '.screen.png');
  // "black" paints the screen's mask (round corners, the Dynamic Island) into every screenshot. Without
  // it the island shows up in one now and then, when the system happens to draw it.
  const screenshotMask = [`--mask=${process.env.STORYDIFF_SCREENSHOT_MASK || 'black'}`];
  return {
    async prepare() {},
    async resetApp() {
      await this.stopApp();
    },
    async stopApp() {
      await simctl('terminate', udid, 'host.exp.Exponent').catch(() => {});
    },
    // `simctl openurl` asks "Open in Expo Go?" on a simulator where nothing approved the exp scheme
    // (Expo CLI approves it when it opens the app). Expo Go's launch argument needs no approval; the
    // other arguments set its preferences for this launch only: no introduction to the developer
    // menu (a newly installed Expo Go shows it over the story) and no floating tools button.
    async openUrl(url) {
      if (appUrl) {
        await simctl(
          'launch',
          '--terminate-running-process',
          udid,
          'host.exp.Exponent',
          '-EXDevMenuIsOnboardingFinished',
          'YES',
          '-EXDevMenuShowFloatingActionButton',
          'NO',
          '-EXDevMenuShowsAtLaunch',
          'NO',
          '--initialUrl',
          url,
        );
      } else {
        await simctl('openurl', udid, url);
      }
    },
    async screenshot() {
      await simctl('io', udid, 'screenshot', '--type=png', ...screenshotMask, shotFile);
      const buf = fs.readFileSync(shotFile);
      fs.rmSync(shotFile, { force: true });
      return buf;
    },
    // Simulator app crashes are reported on the host, as "Expo Go-<date>.ips".
    async saveCrashLogs(dir, since) {
      const reports = path.join(os.homedir(), 'Library/Logs/DiagnosticReports');
      if (!fs.existsSync(reports)) return [];
      const saved: string[] = [];
      for (const name of fs.readdirSync(reports)) {
        const file = path.join(reports, name);
        if (!/^(Expo ?Go|Exponent)/i.test(name) || fs.statSync(file).mtimeMs < since) continue;
        const to = path.join(dir, `crash-${name.replace(/[^\w.-]+/g, '_')}`);
        fs.copyFileSync(file, to);
        saved.push(to);
      }
      return saved;
    },
    async getAppearance() {
      return (await simctl('ui', udid, 'appearance')).stdout.trim();
    },
    async setAppearance(theme) {
      await simctl('ui', udid, 'appearance', theme);
    },
  };
}

function androidDriver(serial: string): Driver {
  const adbPath = adbExecutable();
  const adb = (...a: string[]) => run(adbPath, ['-s', serial, ...a], { encoding: 'utf8' });
  return {
    // The app reaches the channel server through the emulator's loopback.
    async prepare() {
      await adb('reverse', `tcp:${wsPort}`, `tcp:${wsPort}`);
    },
    // Expo Go on Android relaunches its cached production bundle instead of fetching the new one,
    // so a base pass would silently re-run the head bundle. Clearing its data forces a download;
    // it also revokes runtime permissions, so grant notifications again to keep dialogs away.
    async resetApp() {
      await adb('shell', 'pm', 'clear', 'host.exp.exponent').catch(() => {});
      await adb('shell', 'pm', 'grant', 'host.exp.exponent', 'android.permission.POST_NOTIFICATIONS').catch(() => {});
    },
    async stopApp() {
      await adb('shell', 'am', 'force-stop', 'host.exp.exponent').catch(() => {});
      if (!appUrl) return;
      // The storydiff CLI: the emulator can be one that goes on running.
      for (const port of [wsPort, metroPort]) await adb('reverse', '--remove', `tcp:${port}`).catch(() => {});
    },
    // adb shell joins its arguments into one device shell command line: quote the URL's "&"s.
    async openUrl(url) {
      if (appUrl) await adb('reverse', `tcp:${metroPort}`, `tcp:${metroPort}`); // Expo CLI does it when it opens the app
      await adb('shell', 'am', 'start', '-a', 'android.intent.action.VIEW', '-d', `'${url.replaceAll("'", '')}'`, 'host.exp.exponent');
    },
    async screenshot() {
      const { stdout } = await run(adbPath, ['-s', serial, 'exec-out', 'screencap', '-p'], {
        encoding: 'buffer',
        maxBuffer: 64 * 1024 * 1024,
      });
      return stdout;
    },
    // The crash buffer holds Java crashes since boot (the emulator is fresh for each job).
    async saveCrashLogs(dir) {
      const { stdout } = await adb('logcat', '-d', '-b', 'crash');
      if (!stdout.trim()) return [];
      const to = path.join(dir, 'crash-logcat.txt');
      fs.writeFileSync(to, stdout);
      return [to];
    },
    async getAppearance() {
      const { stdout } = await adb('shell', 'cmd', 'uimode', 'night');
      return stdout.includes('yes') ? 'dark' : 'light';
    },
    async setAppearance(theme) {
      await adb('shell', 'cmd', 'uimode', 'night', theme === 'dark' ? 'yes' : 'no');
    },
  };
}

ensureDir(outDir);
const manifestPath = path.join(outDir, 'manifest.json');
const stuckScreenFile = path.join(outDir, STUCK_SCREEN_FILE);
// Nothing from an earlier run into this folder may pass for this run's result.
for (const file of [manifestPath, stuckScreenFile]) fs.rmSync(file, { force: true });

// The base commit may predate Storybook: every head story then reports as added.
if (!fs.existsSync(path.join(appDir, configPath))) {
  console.log(`No ${path.join(appDir, configPath)} in this commit; recording no stories.`);
  fs.writeFileSync(manifestPath, '[]');
  process.exit(0);
}

const device = platform === 'ios' ? iosDriver(deviceId) : androidDriver(deviceId);
const server = `http://127.0.0.1:${wsPort}`;

async function request(method: 'GET' | 'POST', pathname: string, timeoutMs = 5000): Promise<Response | null> {
  try {
    return await fetch(server + pathname, { method, signal: AbortSignal.timeout(timeoutMs) });
  } catch {
    return null;
  }
}

function portInUse(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = net.connect(port, '127.0.0.1');
    socket.once('connect', () => {
      socket.destroy();
      resolve(true);
    });
    socket.once('error', () => resolve(false));
  });
}

if (await portInUse(wsPort)) {
  console.error(`Port ${wsPort} is already in use. Stop any running Storybook/Metro or set STORYDIFF_WS_PORT.`);
  process.exit(1);
}

/** A port nothing listens on right now. */
function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address() as net.AddressInfo;
      srv.close(() => resolve(port));
    });
  });
}

await device.prepare();
await device.resetApp();
// The app takes some styling from the appearance it launches in (iOS and Android paint the
// system-bar areas in it), so always launch in the first theme: every pass, and every reopen
// below, then starts from the same state.
const initialAppearance = await device.getAppearance().catch(() => '');
await device.setAppearance(themes[0]);

// A fresh Metro port per pass, so it never clashes with the previous pass's server shutting down.
const metroPort = await freePort();
const appUrl = process.env.STORYDIFF_APP_URL?.replaceAll('{port}', String(metroPort)) || null;
let isAppOpened = !appUrl; // otherwise the start command opens the app

const logFile = path.join(outDir, 'metro.log');
const logFd = fs.openSync(logFile, 'w');
const metro = spawn('bash', ['-c', startCommand], {
  cwd: appDir,
  detached: true, // own process group, so the whole Metro tree can be stopped at once
  stdio: ['ignore', logFd, logFd],
  env: {
    ...process.env,
    CI: '1',
    RCT_METRO_PORT: String(metroPort),
    STORYBOOK_ENABLED: 'true',
    STORYBOOK_DISABLE_UI: 'true',
    STORYBOOK_WS_HOST: '127.0.0.1',
    STORYBOOK_WS_PORT: String(wsPort),
    STORYBOOK_DISABLE_TELEMETRY: 'true',
    EXPO_NO_TELEMETRY: '1',
  },
});
let metroExit: string | null = null;
metro.on('exit', (code, signal) => {
  metroExit = `exited (${signal ?? code})`;
});

async function stopMetro(): Promise<void> {
  const kill = (signal: NodeJS.Signals) => {
    try {
      process.kill(-metro.pid!, signal);
    } catch {
      /* already gone */
    }
  };
  kill('SIGTERM');
  for (let i = 0; i < 50 && !metroExit; i++) await sleep(200);
  kill('SIGKILL');
  // The next pass binds the same ports.
  for (let i = 0; i < 50 && (await portInUse(wsPort)); i++) await sleep(200);
}

async function waitFor<T>(what: string, attempt: () => Promise<T | null>, timeoutMs = readyTimeoutMs): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    if (metroExit) throw new Error(`Metro ${metroExit} while waiting for ${what}`);
    const result = await attempt();
    if (result) return result;
    if (Date.now() > deadline) throw new Error(`Timed out after ${timeoutMs / 1000}s waiting for ${what}`);
    await sleep(1000);
  }
}

/** Stop the app, drop its cached bundle and open it again on the start command's URL. */
async function reopenApp(url: string): Promise<void> {
  await device.resetApp();
  await device.openUrl(url);
}

/** The last line of an error, e.g. "Operation timed out" from a failed simctl command. */
function lastLine(e: unknown): string {
  return ((e as Error).message ?? String(e)).trim().split('\n').at(-1)?.trim() ?? '';
}

/** The URL the start command opened the app with (Expo CLI logs "› Opening <url> on <device>"). */
function openedUrl(): string | null {
  if (appUrl) return isAppOpened ? appUrl : null;
  const log = stripVTControlCharacters(fs.readFileSync(logFile, 'utf8'));
  return log.match(/\u203A Opening (\S+) on /)?.[1] ?? null;
}

/** Select a story; the channel server answers once the app reports it rendered (1 s budget per try). */
async function selectStory(id: string, tries: number): Promise<boolean> {
  for (let i = 0; i < tries; i++) {
    const res = await request('POST', `/select-story-sync/${encodeURIComponent(id)}`, 10000);
    if (res?.ok) return true;
    await sleep(250);
  }
  return false;
}

/**
 * Capture the selected story once it is on screen and settled. The app reports a story rendered
 * before the device has necessarily painted it (a slow CI simulator showed the previous story for
 * two whole frames), so first wait for the screen to differ from the previous story's capture,
 * then until two consecutive frames match, so late images and animations have settled too.
 */
async function storyScreenshot(previous: Buffer | null): Promise<Buffer> {
  await sleep(200);
  let frame = await device.screenshot();
  const changeDeadline = Date.now() + CHANGE_TIMEOUT_MS;
  while (previous && frame.equals(previous) && Date.now() < changeDeadline) {
    await sleep(300);
    frame = await device.screenshot();
  }
  for (let i = 0; i < 10; i++) {
    await sleep(300);
    const next = await device.screenshot();
    if (next.equals(frame)) return next;
    frame = next;
  }
  console.warn('  ! screen never settled; keeping the last frame');
  return frame;
}

/**
 * Whether the app still renders: select `story` and wait for the screen to move off `frame`.
 * Resolves to the new screen, or null when it stayed on `frame` (or the story did not render).
 */
async function screenMoves(story: Story, frame: Buffer): Promise<Buffer | null> {
  if (!(await selectStory(story.id, 15))) return null;
  const png = await storyScreenshot(frame);
  return png.equals(frame) ? null : png;
}

/** A short key of a screenshot: equal for byte-identical ones. */
const frameKey = (png: Buffer): string => crypto.createHash('sha1').update(png).digest('hex');

/** What an accessibility check of the story on screen has to work with. */
type StoryOnScreen = {
  story: Story;
  theme: string;
  /** The PNG that was just saved for the story, in outDir. */
  file: string;
};

/** The height of Android's status bar in screenshot pixels: "@17105767 -> 136.0px". 0 when the device does not say. */
async function statusBarHeight(serial: string): Promise<number> {
  const lookup = ['cmd', 'overlay', 'lookup', 'android', 'android:dimen/status_bar_height'];
  const said = await run(adbExecutable(), ['-s', serial, 'shell', ...lookup], { encoding: 'utf8' }).catch(() => null);
  return Number(/([\d.]+)px/.exec(said?.stdout ?? '')?.[1] ?? 0);
}

// The app answers over the Storybook channel when it has storydiff's decorator
// (packages/cli/src/native-a11y/probe.ts); without it no story gets results, and a11y.json says why.
const a11y = nativeA11yRun({
  channel: server,
  platform,
  enabled: process.env.STORYDIFF_A11Y !== 'false',
  scale: Number(process.env.STORYDIFF_SCREEN_SCALE) || undefined,
  top: platform === 'android' ? await statusBarHeight(deviceId) : 0,
});

/**
 * Accessibility results for the story on screen, in the shape the web capture saves
 * (`{ violations, incomplete }`, see A11yResults in packages/cli/src/lib.ts); they go into the
 * story's manifest entry as `a11y` and from there into the report.
 */
async function storyA11y(on: StoryOnScreen): Promise<A11yResults | undefined> {
  return a11y.check({ storyId: on.story.id, screenshot: readPng(path.join(outDir, on.file)) });
}

const manifest: ManifestEntry[] = [];
let total = 0;

/** Stop Metro and the app, and put the appearance back. */
async function cleanUp(): Promise<void> {
  await stopMetro();
  await device.stopApp();
  if (THEMES.has(initialAppearance)) await device.setAppearance(initialAppearance).catch(() => {});
}
// Metro runs in a process group of its own: a Ctrl+C in the terminal would leave it running. A
// second signal while cleaning up (an impatient Ctrl+C, or the terminal's and the CLI's at once)
// must not cut the cleanup short.
let isStopping = false;
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) {
  process.on(signal, () => {
    if (isStopping) return;
    isStopping = true;
    void cleanUp().finally(() => process.exit(130));
  });
}

try {
  const index = await waitFor('the Storybook channel server', async () => {
    const res = await request('GET', '/index.json');
    return res?.ok ? ((await res.json()) as StorybookIndex) : null;
  });
  const stories = listStories(index);
  // From this folder, not appDir: an app in a submodule would give paths from the submodule's root.
  const files = storyFiles(listStories(index, []), '.');
  total = stories.length * themes.length;
  console.log(`${platform}: ${stories.length} stories × ${themes.length} themes`);

  const [firstStory] = stories;
  if (firstStory) {
    const appReady = (timeoutMs?: number) =>
      waitFor('the app to connect and render a story', async () => (await selectStory(firstStory.id, 1)) || null, timeoutMs);

    // The first launch may install Expo Go, then bundle: allow the full ready timeout. Expo Go
    // sometimes fails to download the bundle Metro is still building ("Failed to download asset
    // bundle") and then sits on its error screen, or it quits on a busy simulator, so reopen it
    // when no story rendered in time.
    let reopenAt = 0;
    let relaunches = 0;
    await waitFor('the app to connect and render a story', async () => {
      if (await selectStory(firstStory.id, 1)) return true;
      if (appUrl && !isAppOpened && (await portInUse(metroPort))) {
        await device.openUrl(appUrl).then(
          () => {
            isAppOpened = true;
          },
          (e) => console.warn(`  ! opening the app failed (${lastLine(e)}); trying again`),
        );
      }
      const url = openedUrl();
      if (url && !reopenAt) reopenAt = Date.now() + RELAUNCH_AFTER_MS;
      if (url && relaunches < MAX_RELAUNCHES && Date.now() > reopenAt) {
        relaunches++;
        console.warn(`  ! no story rendered yet; reopening the app (${relaunches}/${MAX_RELAUNCHES})`);
        reopenAt = Date.now() + RELAUNCH_AFTER_MS;
        try {
          await reopenApp(url);
        } catch (e) {
          // e.g. simctl openurl: "Operation timed out". Not fatal: try again soon.
          console.warn(`  ! reopening failed (${lastLine(e)}); trying again in ${REOPEN_RETRY_MS / 1000}s`);
          reopenAt = Date.now() + REOPEN_RETRY_MS;
        }
      }
      return null;
    });

    // Expo Go can crash mid-capture (seen: SIGSEGV in React Native's Scheduler while stories
    // switch). Then reopen it, wait for a story, and carry on, a few times per pass.
    let recoveries = 0;
    const recover = async (why: string, theme: string): Promise<boolean> => {
      const url = openedUrl();
      if (!url || recoveries >= MAX_RECOVERIES) return false;
      recoveries++;
      console.warn(`  ! ${why}; reopening the app (${recoveries}/${MAX_RECOVERIES})`);
      await device.setAppearance(themes[0]); // launch as the start command did
      for (let attempt = 1; ; attempt++) {
        try {
          await reopenApp(url);
          break;
        } catch (e) {
          if (attempt >= 3) throw e;
          console.warn(`  ! reopening failed (${lastLine(e)}); trying again in ${REOPEN_RETRY_MS / 1000}s`);
          await sleep(REOPEN_RETRY_MS);
        }
      }
      await appReady(RELAUNCH_AFTER_MS);
      if (theme !== themes[0]) {
        await device.setAppearance(theme);
        await sleep(1000);
        await appReady(120_000);
      }
      return true;
    };

    const shouldCheckSameScreen = process.env.STORYDIFF_SAME_SCREEN_CHECK !== 'false';
    /** Whether the app was reopened because it stopped rendering: the second time, the capture fails. */
    let wasReopenedWhenStuck = false;
    /** Each theme's screenshots (frameKey) by story id, to tell whether switching the appearance changed anything. */
    const framesByTheme = new Map<string, Map<string, string>>();

    /** Stories in a row that did not render once the app could not be reopened any more. */
    let lostInARow = 0;

    for (const theme of themes) {
      await device.setAppearance(theme);
      // Some apps restart their activity on a dark-mode switch; wait until stories render again.
      await sleep(1000);
      await appReady(120_000).catch(async (e: Error) => {
        if (!(await recover(`no story rendered after switching to ${theme}`, theme))) throw e;
      });
      let previous: Buffer | null = null; // the first story is already on screen (appReady)
      /** One frameKey per story of this pass so far (null: the story failed), for sameScreenCheck. */
      const frames: (string | null)[] = [];
      /** Runs of alike stories (by their first story) that were found not to be a stuck app. */
      const alike = new Set<number>();
      const themeFrames = new Map<string, string>();
      framesByTheme.set(theme, themeFrames);
      for (let i = 0; i < stories.length; i++) {
        const story = stories[i];
        if (!story) break;
        const entry = { id: story.id, title: story.title, name: story.name, platform: platform, theme, storyFile: files.get(story.id) };
        const file = `${safeId(story.id)}__${theme}.png`;
        let frame: string | null = null;
        try {
          let isRendered = await selectStory(story.id, 15);
          if (!isRendered) {
            if (await recover(`${story.id} did not render`, theme)) {
              previous = null; // the screen now shows the first story, not the previous capture
              isRendered = await selectStory(story.id, 15);
            } else {
              lostInARow++;
            }
          }
          if (!isRendered) throw new Error('story did not render');
          lostInARow = 0;
          const png = await storyScreenshot(previous);
          fs.writeFileSync(path.join(outDir, file), png);
          previous = png;
          frame = frameKey(png);
          themeFrames.set(story.id, frame);
          const results = await storyA11y({ story, theme, file });
          manifest.push({ ...entry, file, ...(results && { a11y: results }) });
        } catch (e) {
          console.error(`  ✗ ${story.id} [${platform}, ${theme}]: ${(e as Error).message}`);
          manifest.push({ ...entry, file: null, error: (e as Error).message });
        }
        if (lostInARow >= MAX_LOST_IN_A_ROW) {
          throw new Error(
            `${lostInARow} stories in a row did not render, and the app was reopened ${MAX_RECOVERIES} times already: ` +
              `stopping instead of trying each of the stories left. Look for the app's error in ${logFile}.`,
          );
        }
        frames[i] = frame;

        if (!shouldCheckSameScreen || !previous) continue;
        const check = sameScreenCheck(frames, stories, alike);
        if (check.kind === 'ok') continue;
        const run = stories.slice(check.start, check.start + check.count);
        if (check.kind === 'alike') {
          console.warn(
            `  ! all ${check.count} stories look the same in ${theme}: too few to tell whether the app rendered them. Look at ${path.join(outDir, file)}.`,
          );
          alike.add(check.start);
          continue;
        }
        const isAlike = check.count > 1; // one story: the last of the pass, which every pass checks
        let moved: Buffer | null = null;
        for (const probe of check.probes.flatMap((p) => stories[p] ?? [])) {
          if (isAlike) {
            console.warn(`  ! ${check.count} stories in a row look the same (${storyList(run)}); does the screen change for ${probe.id}?`);
          }
          moved = await screenMoves(probe, previous);
          if (moved) break;
        }
        if (moved) {
          if (isAlike) console.warn('    it does: they look alike');
          previous = moved;
          alike.add(check.start);
          continue;
        }
        if (!wasReopenedWhenStuck && (await recover('it does not: the app stopped rendering stories', theme))) {
          wasReopenedWhenStuck = true;
          // Those stories were not rendered: take them again.
          console.warn(`  ! capturing ${storyList(run)} again`);
          manifest.splice(manifest.length - check.count);
          for (const s of run) themeFrames.delete(s.id);
          frames.length = check.start;
          previous = null; // the screen now shows the first story
          i = check.start - 1;
          continue;
        }
        fs.writeFileSync(stuckScreenFile, previous);
        throw new Error(
          stuckScreenMessage({ stories: run, platform, theme, reopened: wasReopenedWhenStuck, screenFile: stuckScreenFile, logFile }),
        );
      }
    }

    // An appearance switch that did not apply looks like a theme-independent app: warn, never fail.
    for (const theme of themes.slice(1)) {
      if (appearanceUnchanged(framesByTheme.get(themes[0])!, framesByTheme.get(theme)!)) {
        console.warn(
          `  ! every ${theme} screenshot is identical to its ${themes[0]} one: the appearance switch did not reach the app, ` +
            `or the app ignores the device appearance (e.g. "userInterfaceStyle": "${themes[0]}" in app.json).`,
        );
      }
    }
  }
} catch (e) {
  console.error((e as Error).message);
  await device.screenshot().then(
    (png) => fs.writeFileSync(path.join(outDir, 'failure.png'), png),
    () => {},
  );
  const crashes = await device.saveCrashLogs(outDir, startedAt).catch((): string[] => []);
  console.error(crashes.length ? `Expo Go crash logs: ${crashes.map((f) => path.basename(f)).join(', ')}` : 'No Expo Go crash logs.');
  const tail = fs.readFileSync(logFile, 'utf8').split('\n').slice(-40).join('\n');
  console.error(`--- last lines of ${logFile} ---\n${tail}`);
  process.exitCode = 1;
} finally {
  a11y.close();
  await cleanUp();
  fs.closeSync(logFd);
}

if (process.exitCode) process.exit();
fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2));
const a11yStatus = a11y.status();
fs.writeFileSync(path.join(outDir, 'a11y.json'), JSON.stringify(a11yStatus, null, 2));
if (a11yStatus.checked) {
  console.log(
    `accessibility: checked ${a11yStatus.stories} screenshots (median ${a11yStatus.ms!.probe} ms asking the app, ${a11yStatus.ms!.check} ms checking)`,
  );
}
const ok = manifest.filter((m) => m.file).length;
console.log(`captured ${ok}/${total} ${platform} screenshots (themes: ${themes.join(', ')}) -> ${outDir}`);
if (ok < total) process.exitCode = 1;
