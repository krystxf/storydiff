// Screenshot every React Native Storybook story (per appearance) on a prepared device.
//
//   node capture.mts --platform ios|android --device-id <udid|serial> --out <dir>
//                    [--themes light,dark] [--app-dir .] [--config-path .rnstorybook]
//
// Env: STORYDIFF_START_COMMAND  starts Metro and opens the app on the device
//                         (default: npx expo start --<platform> --localhost --no-dev --minify)
//      STORYDIFF_WS_PORT        Storybook channel server port (default 7007); Metro gets a free port
//                         through RCT_METRO_PORT
//      STORYDIFF_READY_TIMEOUT  seconds to wait for Metro + the app to come up (default 600)
//      STORYDIFF_IGNORE_STORY_NAMES
//
// The start command runs with STORYBOOK_ENABLED=true (Metro swaps the app entry for Storybook),
// STORYBOOK_DISABLE_UI=true (the story renders alone, without the on-device sidebar) and the
// Storybook channel server on 127.0.0.1:STORYDIFF_WS_PORT. The app connects to that server, which
// lists stories (GET /index.json) and switches them (POST /select-story-sync/:id, answered once
// the story rendered). Each "theme" is the device appearance (light/dark).
//
// Writes <out>/<storyId>__<theme>.png, <out>/manifest.json and <out>/metro.log (plus
// <out>/failure.png, the device screen, when the capture fails).
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { setTimeout as sleep } from 'node:timers/promises';
import {
  listStories, ensureDir, safe, parseArgs, isPlatform,
  type ManifestEntry, type Platform, type StorybookIndex,
} from './lib.mts';

const run = promisify(execFile);
const THEMES = new Set(['light', 'dark']);
/** Reopen the app when no story rendered this long after the start command opened it. */
const RELAUNCH_AFTER_MS = 180_000;
const MAX_RELAUNCHES = 2;
/** How long to wait for the screen to move off the previous story (two stories may look alike). */
const CHANGE_TIMEOUT_MS = 6000;

const args = parseArgs(process.argv.slice(2));
const platform = args.platform;
const deviceId = typeof args['device-id'] === 'string' ? args['device-id'] : '';
const outDir = typeof args.out === 'string' ? args.out : '';
/** The Expo app's folder: Metro starts there, and configPath is relative to it. */
const appDir = String(args['app-dir'] ?? '.');
const configPath = String(args['config-path'] ?? '.rnstorybook');
const themes = String(args.themes ?? 'light').split(',').map((s) => s.trim()).filter(Boolean);
const wsPort = parseInt(process.env.STORYDIFF_WS_PORT || '7007', 10);
const readyTimeoutMs = parseInt(process.env.STORYDIFF_READY_TIMEOUT || '600', 10) * 1000;

if (!isPlatform(platform) || !deviceId || !outDir) {
  console.error('Usage: capture.mts --platform ios|android --device-id <udid|serial> --out <dir> [--themes light,dark] [--app-dir .] [--config-path .rnstorybook]');
  process.exit(1);
}
const badTheme = themes.find((t) => !THEMES.has(t));
if (badTheme) {
  console.error(`Unsupported theme "${badTheme}": themes are device appearances (light, dark).`);
  process.exit(1);
}
const startCommand = process.env.STORYDIFF_START_COMMAND || `npx expo start --${platform} --localhost --no-dev --minify`;

/** The few device operations capture needs, per platform. */
interface Driver {
  /** Called before Metro starts. */
  prepare(): Promise<void>;
  /** Stop the app and drop anything that would let it skip loading this pass's bundle. */
  resetApp(): Promise<void>;
  stopApp(): Promise<void>;
  /** Open the app on a URL (the one the start command opened it with). */
  openUrl(url: string): Promise<void>;
  screenshot(): Promise<Buffer>;
  getAppearance(): Promise<string>;
  setAppearance(theme: string): Promise<void>;
}

function iosDriver(udid: string): Driver {
  const simctl = (...a: string[]) => run('xcrun', ['simctl', ...a], { encoding: 'utf8' });
  const shotFile = path.join(outDir, '.screen.png');
  return {
    async prepare() {},
    async resetApp() { await this.stopApp(); },
    async stopApp() { await simctl('terminate', udid, 'host.exp.Exponent').catch(() => {}); },
    async openUrl(url) { await simctl('openurl', udid, url); },
    async screenshot() {
      await simctl('io', udid, 'screenshot', '--type=png', shotFile);
      const buf = fs.readFileSync(shotFile);
      fs.rmSync(shotFile, { force: true });
      return buf;
    },
    async getAppearance() { return (await simctl('ui', udid, 'appearance')).stdout.trim(); },
    async setAppearance(theme) { await simctl('ui', udid, 'appearance', theme); },
  };
}

function androidDriver(serial: string): Driver {
  const adb = (...a: string[]) => run('adb', ['-s', serial, ...a], { encoding: 'utf8' });
  return {
    // The app reaches the channel server through the emulator's loopback.
    async prepare() { await adb('reverse', `tcp:${wsPort}`, `tcp:${wsPort}`); },
    // Expo Go on Android relaunches its cached production bundle instead of fetching the new one,
    // so a base pass would silently re-run the head bundle. Clearing its data forces a download;
    // it also revokes runtime permissions, so grant notifications again to keep dialogs away.
    async resetApp() {
      await adb('shell', 'pm', 'clear', 'host.exp.exponent').catch(() => {});
      await adb('shell', 'pm', 'grant', 'host.exp.exponent', 'android.permission.POST_NOTIFICATIONS').catch(() => {});
    },
    async stopApp() { await adb('shell', 'am', 'force-stop', 'host.exp.exponent').catch(() => {}); },
    // adb shell joins its arguments into one device shell command line: quote the URL's "&"s.
    async openUrl(url) {
      await adb('shell', 'am', 'start', '-a', 'android.intent.action.VIEW', '-d', `'${url.replaceAll("'", '')}'`, 'host.exp.exponent');
    },
    async screenshot() {
      const { stdout } = await run('adb', ['-s', serial, 'exec-out', 'screencap', '-p'], {
        encoding: 'buffer',
        maxBuffer: 64 * 1024 * 1024,
      });
      return stdout;
    },
    async getAppearance() {
      const { stdout } = await adb('shell', 'cmd', 'uimode', 'night');
      return /yes/.test(stdout) ? 'dark' : 'light';
    },
    async setAppearance(theme) { await adb('shell', 'cmd', 'uimode', 'night', theme === 'dark' ? 'yes' : 'no'); },
  };
}

ensureDir(outDir);
const manifestPath = path.join(outDir, 'manifest.json');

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
    socket.once('connect', () => { socket.destroy(); resolve(true); });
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

// A fresh Metro port per pass, so it never clashes with the previous pass's server shutting down.
const metroPort = await freePort();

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
metro.on('exit', (code, signal) => { metroExit = `exited (${signal ?? code})`; });

async function stopMetro(): Promise<void> {
  const kill = (signal: NodeJS.Signals) => { try { process.kill(-metro.pid!, signal); } catch { /* already gone */ } };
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

/** The URL the start command opened the app with (Expo CLI logs "› Opening <url> on <device>"). */
function openedUrl(): string | null {
  const log = fs.readFileSync(logFile, 'utf8').replace(/\x1b\[[0-9;]*m/g, '');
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

const manifest: ManifestEntry[] = [];
let total = 0;
const initialAppearance = await device.getAppearance().catch(() => '');

try {
  const index = await waitFor('the Storybook channel server', async () => {
    const res = await request('GET', '/index.json');
    return res?.ok ? ((await res.json()) as StorybookIndex) : null;
  });
  const stories = listStories(index);
  total = stories.length * themes.length;
  console.log(`${platform}: ${stories.length} stories × ${themes.length} themes`);

  if (stories.length) {
    const appReady = (timeoutMs?: number) =>
      waitFor('the app to connect and render a story', async () => (await selectStory(stories[0].id, 1)) || null, timeoutMs);

    // The first launch may install Expo Go, then bundle: allow the full ready timeout. Expo Go
    // sometimes fails to download the bundle Metro is still building ("Failed to download asset
    // bundle") and then sits on its error screen, so reopen it when no story rendered in time.
    let openedAt = 0;
    let relaunches = 0;
    await waitFor('the app to connect and render a story', async () => {
      if (await selectStory(stories[0].id, 1)) return true;
      const url = openedUrl();
      if (url && !openedAt) openedAt = Date.now();
      if (url && relaunches < MAX_RELAUNCHES && Date.now() - openedAt > RELAUNCH_AFTER_MS) {
        relaunches++;
        console.warn(`  ! no story rendered ${RELAUNCH_AFTER_MS / 1000}s after the app opened; reopening it (${relaunches}/${MAX_RELAUNCHES})`);
        await device.resetApp();
        await device.openUrl(url);
        openedAt = Date.now();
      }
      return null;
    });

    for (const theme of themes) {
      await device.setAppearance(theme);
      // Some apps restart their activity on a dark-mode switch; wait until stories render again.
      await sleep(1000);
      await appReady(120_000);
      let previous: Buffer | null = null; // the first story is already on screen (appReady)
      for (const story of stories) {
        const entry = { id: story.id, title: story.title, name: story.name, platform: platform as Platform, theme };
        const file = `${safe(story.id)}__${theme}.png`;
        try {
          if (!(await selectStory(story.id, 15))) throw new Error('story did not render');
          const png = await storyScreenshot(previous);
          fs.writeFileSync(path.join(outDir, file), png);
          previous = png;
          manifest.push({ ...entry, file });
        } catch (e) {
          console.error(`  ✗ ${story.id} [${platform}, ${theme}]: ${(e as Error).message}`);
          manifest.push({ ...entry, file: null, error: (e as Error).message });
        }
      }
    }
  }
} catch (e) {
  console.error((e as Error).message);
  await device.screenshot().then((png) => fs.writeFileSync(path.join(outDir, 'failure.png'), png), () => {});
  const tail = fs.readFileSync(logFile, 'utf8').split('\n').slice(-40).join('\n');
  console.error(`--- last lines of ${logFile} ---\n${tail}`);
  process.exitCode = 1;
} finally {
  await stopMetro();
  fs.closeSync(logFd);
  await device.stopApp();
  if (THEMES.has(initialAppearance)) await device.setAppearance(initialAppearance).catch(() => {});
}

if (process.exitCode) process.exit();
fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2));
const ok = manifest.filter((m) => m.file).length;
console.log(`captured ${ok}/${total} ${platform} screenshots (themes: ${themes.join(', ')}) -> ${outDir}`);
if (ok < total) process.exitCode = 1;
