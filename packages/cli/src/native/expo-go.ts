/* oxlint-disable typescript/no-unsafe-type-assertion */
// Expo Go on the device: the app that runs the project's Storybook bundle. Expo CLI installs it
// when it opens a project itself; storydiff opens the project on a device of its choosing, so it
// installs Expo Go there, from Expo CLI's download cache when that has the right version.

import { execFile, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

const BUNDLE_ID = 'host.exp.Exponent';
const simctl = (...args: string[]): string =>
  execFileSync('xcrun', ['simctl', ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });

/** The Expo SDK of the app in `appDir` (58 for expo 58.1.3); throws when expo is not installed. */
export function expoSdk(appDir: string): number {
  let file: string;
  try {
    file = createRequire(path.join(path.resolve(appDir), 'package.json')).resolve('expo/package.json');
  } catch {
    throw new Error(
      `The expo package is not installed in ${path.resolve(appDir)}. Install the project's dependencies first (storydiff runs the stories in Expo Go).`,
    );
  }
  return Number((JSON.parse(fs.readFileSync(file, 'utf8')) as { version: string }).version.split('.')[0]);
}

/** The version of the Expo Go on the simulator, or null when there is none. */
function installedVersion(udid: string): string | null {
  try {
    const app = simctl('get_app_container', udid, BUNDLE_ID).trim();
    return execFileSync('plutil', ['-extract', 'CFBundleShortVersionString', 'raw', path.join(app, 'Info.plist')], {
      encoding: 'utf8',
    }).trim();
  } catch {
    return null;
  }
}

/** The newest Expo Go for the SDK that Expo CLI or storydiff downloaded before, if any. */
export function cachedExpoGo(sdk: number, dirs: string[] = cacheDirs()): string | null {
  const found: { file: string; version: number[] }[] = [];
  for (const dir of dirs) {
    if (!fs.existsSync(dir)) continue;
    for (const name of fs.readdirSync(dir)) {
      const m = /^Expo-Go-(\d+(?:\.\d+)*)\.tar\.app$/.exec(name);
      if (m && Number(m[1].split('.')[0]) === sdk && fs.existsSync(path.join(dir, name, 'Info.plist'))) {
        found.push({ file: path.join(dir, name), version: m[1].split('.').map(Number) });
      }
    }
  }
  found.sort((a, b) => {
    for (let i = 0; i < 3; i++) if ((b.version[i] ?? 0) !== (a.version[i] ?? 0)) return (b.version[i] ?? 0) - (a.version[i] ?? 0);
    return 0;
  });
  return found[0]?.file ?? null;
}

const ownCache = (): string => path.join(os.homedir(), 'Library/Caches/storydiff/expo-go');
const cacheDirs = (): string[] => [path.join(os.homedir(), '.expo/ios-simulator-app-cache'), ownCache()];

/** Expo Go is 160 MB for a simulator and 220 MB for Android: a download that takes longer than this is stuck. */
const DOWNLOAD_TIMEOUT_MS = 10 * 60_000;

const offline = (sdk: number, platform: 'ios' | 'android', e: unknown): Error => {
  const why = e instanceof Error && e.name === 'TimeoutError' ? `it took over ${DOWNLOAD_TIMEOUT_MS / 60_000} minutes` : String(e);
  return new Error(
    `Expo Go for SDK ${sdk} is not on this device and could not be downloaded (${why.replace(/^Error: /, '')}). ` +
      `Connect to the internet and run storydiff again, or install it once with: npx expo start --${platform}`,
  );
};

/** Where Expo has the newest Expo Go for the SDK. */
async function expoGoUrl(sdk: number, platform: 'ios' | 'android'): Promise<string> {
  let url: string | undefined;
  try {
    const res = await fetch('https://api.expo.dev/v2/versions/latest', { signal: AbortSignal.timeout(30_000) });
    if (!res.ok) throw new Error(`api.expo.dev answered ${res.status}`);
    const { data } = (await res.json()) as { data: { sdkVersions: Record<string, { iosClientUrl?: string; androidClientUrl?: string }> } };
    url = data.sdkVersions[`${sdk}.0.0`]?.[`${platform}ClientUrl`];
  } catch (e) {
    throw offline(sdk, platform, e instanceof Error ? e.message : e);
  }
  if (!url)
    throw new Error(
      `There is no Expo Go for Expo SDK ${sdk}. Expo Go only runs current SDKs: upgrade expo, or capture with a development build in CI.`,
    );
  return url;
}

async function downloadTo(file: string, url: string): Promise<void> {
  const res = await fetch(url, { signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS) });
  if (!res.ok || !res.body) throw new Error(`the download answered ${res.status}`);
  await fs.promises.writeFile(file, res.body);
}

async function download(sdk: number, log: (message: string) => void): Promise<string> {
  const url = await expoGoUrl(sdk, 'ios');
  const name = path.basename(new URL(url).pathname).replace(/\.gz$/, ''); // Expo-Go-58.0.9.tar
  const app = path.join(ownCache(), `${name}.app`);
  log(`Downloading Expo Go for SDK ${sdk} (once): ${url}`);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'storydiff-expo-go-'));
  try {
    const archive = path.join(tmp, 'expo-go.tar.gz');
    await downloadTo(archive, url);
    const unpacked = path.join(tmp, 'app');
    fs.mkdirSync(unpacked);
    execFileSync('tar', ['-xzf', archive, '-C', unpacked]);
    fs.mkdirSync(ownCache(), { recursive: true });
    fs.rmSync(app, { recursive: true, force: true });
    fs.renameSync(unpacked, app);
  } catch (e) {
    throw offline(sdk, 'ios', e);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
  return app;
}

/** Make sure the simulator has the Expo Go that runs the app's Expo SDK. */
export async function ensureExpoGo(udid: string, appDir: string, log: (message: string) => void): Promise<void> {
  const sdk = expoSdk(appDir);
  const have = installedVersion(udid);
  if (have && Number(have.split('.')[0]) === sdk) return;
  const app = cachedExpoGo(sdk) ?? (await download(sdk, log));
  log(
    have ? `Replacing Expo Go ${have} on the simulator with the one for SDK ${sdk}` : `Installing Expo Go for SDK ${sdk} on the simulator`,
  );
  try {
    simctl('install', udid, app);
  } catch (e) {
    throw new Error(
      `Installing Expo Go on the simulator failed: ${String((e as { stderr?: string }).stderr ?? e)
        .trim()
        .split('\n')
        .at(-1)}`,
      { cause: e },
    );
  }
}

/**
 * The oldest Expo Go for Android known to have the launch parameters (see run.ts) that keep its
 * developer menu, its introduction and its floating button off the stories. SDK 57 has none of them.
 */
const OLDEST_ON_ANDROID = '58.0.7';

/**
 * Make sure the emulator has the Expo Go that runs the app's Expo SDK: the APK that Expo CLI and the
 * action install too. It stays on the virtual device, so it is downloaded once for each.
 */
export async function ensureExpoGoOnAndroid({
  adb,
  serial,
  appDir,
  log,
}: {
  adb: string;
  serial: string;
  appDir: string;
  log: (message: string) => void;
}): Promise<void> {
  const run = (...args: string[]): Promise<{ stdout: string }> => promisify(execFile)(adb, ['-s', serial, ...args]);
  const sdk = expoSdk(appDir);
  const oldestSdk = Number.parseInt(OLDEST_ON_ANDROID, 10);
  if (sdk < oldestSdk) {
    throw new Error(
      `This app uses Expo SDK ${sdk}, whose Expo Go for Android shows its developer menu over every story. An Android emulator needs Expo SDK ${oldestSdk} or newer; an iPhone simulator works.`,
    );
  }
  const have = /versionName=(\S+)/.exec((await run('shell', 'dumpsys', 'package', 'host.exp.exponent')).stdout)?.[1];
  if (have && Number.parseInt(have, 10) === sdk && have.localeCompare(OLDEST_ON_ANDROID, 'en', { numeric: true }) >= 0) return;
  const url = await expoGoUrl(sdk, 'android');
  log(`${have ? `Replacing Expo Go ${have}` : 'Installing Expo Go'} on the emulator for SDK ${sdk} (once): ${url}`);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'storydiff-expo-go-'));
  try {
    const apk = path.join(tmp, 'expo-go.apk');
    await downloadTo(apk, url).catch((e: unknown) => {
      throw offline(sdk, 'android', e);
    });
    if (have) await run('uninstall', 'host.exp.exponent'); // Android does not install an older version over a newer one
    await run('install', '-g', apk); // -g: with every permission, so that no dialog covers a story
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}
