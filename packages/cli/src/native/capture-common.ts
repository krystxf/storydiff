// What the platforms' capture.ts scripts share: their arguments, finding out whether a commit has
// stories, clearing an earlier run's outputs, console progress, running a build or a test with its
// output in a log, and checking the manifest.json a native test wrote.

import path from 'node:path';
import { stripVTControlCharacters } from 'node:util';

import * as Clock from 'effect/Clock';
import * as Effect from 'effect/Effect';
import { FileSystem } from 'effect/FileSystem';
import type { PlatformError } from 'effect/PlatformError';
import * as ChildProcess from 'effect/process/ChildProcess';
import * as Result from 'effect/Result';
import * as Schedule from 'effect/Schedule';
import * as Schema from 'effect/Schema';
import * as Stream from 'effect/Stream';

import { messageOf } from '../errors.ts';
import { manifestEntrySchema } from '../report.ts';
import { STOP_TIMEOUT } from '../runtime.ts';

/** The device family a screenshot comes from. */
const devicePlatformSchema = Schema.Literals(['ios', 'android']);
export type DevicePlatform = typeof devicePlatformSchema.Type;
export const isDevicePlatform = Schema.is(devicePlatformSchema);
const PLATFORM_LABEL = { ios: 'iOS', android: 'Android' };

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

export type Theme = 'light' | 'dark';
export const isTheme = (theme: string): theme is Theme => theme === 'light' || theme === 'dark';

/** "light, dark" -> ['light', 'dark'] (default both); throws for anything but light and dark. */
export function parseThemes(arg: string | undefined): [Theme, ...Theme[]] {
  const themes = (arg || 'light,dark')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  const [first, ...rest] = themes.filter(isTheme);
  if (!first || !themes.every(isTheme)) {
    throw new Error(`Unsupported themes "${themes.join(',')}": use light, dark or both.`);
  }
  return [first, ...rest];
}

/**
 * Stop this capture when the process that started it is gone: nothing tells it that the storydiff CLI was
 * killed with kill -9, only that it has another parent then. It would go on using the device.
 */
export function stopWithParent(): void {
  const parent = process.ppid;
  setInterval(() => process.ppid === parent || process.kill(process.pid, 'SIGTERM'), 500).unref();
}

/** Delete `names` and every *.png in `dir`, so nothing stale from an earlier run is validated or uploaded. */
export const clearOutputs = Effect.fnUntraced(function* (dir: string, names: string[]) {
  const fs = yield* FileSystem;
  for (const name of yield* fs.readDirectory(dir)) {
    if (names.includes(name) || name.endsWith('.png')) yield* fs.remove(path.join(dir, name), { recursive: true, force: true });
  }
});

/**
 * The first file under `dir` (depth-first, a folder's own files before its subfolders) whose name
 * ends with `ext` and whose content matches `re`. Hidden folders and `skipDirs` are not searched;
 * a missing `dir` (e.g. the app folder doesn't exist in this commit) finds nothing.
 */
export const findStoryImport = Effect.fnUntraced(function* (
  dir: string,
  ext: string,
  re: RegExp,
  skipDirs: ReadonlySet<string>,
): Effect.fn.Return<string | null, PlatformError, FileSystem> {
  const fs = yield* FileSystem;
  const entries = yield* Effect.orElseSucceed(fs.readDirectoryEntries(dir), () => []);
  for (const e of entries) {
    const file = path.join(dir, e.name);
    if (e.type === 'File' && e.name.endsWith(ext) && re.test(yield* fs.readFileString(file))) return file;
  }
  for (const e of entries) {
    if (e.type !== 'Directory' || e.name.startsWith('.') || skipDirs.has(e.name)) continue;
    const found = yield* findStoryImport(path.join(dir, e.name), ext, re, skipDirs);
    if (found) return found;
  }
  return null;
});

/**
 * Split a command-line string into arguments the way a POSIX shell would, without expanding
 * anything: whitespace separates, '…' is literal, "…" honors \" \\ \$ \`, and \ escapes outside
 * quotes. `-skipMacroValidation 'OTHER_SWIFT_FLAGS=$(inherited) -D CI'` -> 2 arguments.
 */
export function splitArgs(line: string): string[] {
  const out: string[] = [];
  let cur = '';
  let isInWord = false;
  let quote: "'" | '"' | null = null;
  for (let i = 0; i < line.length; i++) {
    const c = line.charAt(i);
    if (quote === "'") {
      if (c === "'") quote = null;
      else cur += c;
    } else if (quote === '"') {
      if (c === '"') quote = null;
      else if (c === '\\' && i + 1 < line.length && '"\\$`'.includes(line.charAt(i + 1))) cur += line[++i];
      else cur += c;
    } else if (c === "'" || c === '"') {
      quote = c;
      isInWord = true;
    } else if (c === '\\' && i + 1 < line.length) {
      cur += line[++i];
      isInWord = true;
    } else if (/\s/.test(c)) {
      if (isInWord) out.push(cur);
      cur = '';
      isInWord = false;
    } else {
      cur += c;
      isInWord = true;
    }
  }
  if (quote) throw new Error(`Unterminated ${quote} quote in: ${line}`);
  if (isInWord) out.push(cur);
  return out;
}

/** Quote an argument for a copy-pasteable shell command line. */
export const shellQuote = (a: string): string => (/^[\w@%+=:,./-]+$/.test(a) ? a : `'${a.replaceAll("'", `'\\''`)}'`);

export type Progress = { say: (msg: string) => void; quietFor: () => number };

/** Console progress: `say` prefixes the time since start; `quietFor` is how long nothing was said. */
export const progress: Effect.Effect<Progress> = Clock.clockWith((clock) =>
  Effect.sync(() => {
    const now = () => clock.currentTimeMillisUnsafe();
    const startedAt = now();
    let lastSaid = startedAt;
    const elapsed = (): string => {
      const s = Math.round((now() - startedAt) / 1000);
      return `${Math.floor(s / 60)}m${String(s % 60).padStart(2, '0')}s`;
    };
    return {
      say(msg) {
        console.log(`  [${elapsed()}] ${msg}`);
        lastSaid = now();
      },
      quietFor: () => now() - lastSaid,
    };
  }),
);

/** Print a "still running" line when the console has been quiet this long. */
const HEARTBEAT_MS = 120_000;

/**
 * Run a command with its output in `logFile` and a summary on the console: `onLine` gets each line
 * and says what is worth it, `what` is what the command is doing. Returns the exit code: 127 for a
 * command that cannot start, which is reported with `hint`, and 128 for one that a signal ended.
 */
export const runLogged = Effect.fnUntraced(function* (
  command: string,
  args: readonly string[],
  options: ChildProcess.CommandOptions,
  c: { logFile: string; summary: Progress; onLine: (line: string) => void; what: () => string; hint?: string },
) {
  // Both streams write to it: each at its end.
  const log = yield* (yield* FileSystem).open(c.logFile, { flag: 'a' });
  const started = yield* Effect.result(
    ChildProcess.make(command, args, { stdin: 'ignore', detached: false, forceKillAfter: STOP_TIMEOUT, ...options }),
  );
  if (Result.isFailure(started)) {
    console.error(`Cannot run ${command} (${messageOf(started.failure.reason.cause)}).${c.hint ?? ''}`);
    return 127;
  }
  const child = started.success;

  let lineCount = 0;
  yield* Effect.sync(() => {
    if (c.summary.quietFor() >= HEARTBEAT_MS) c.summary.say(`still ${c.what()}… (${lineCount} lines of output so far)`);
  }).pipe(Effect.repeat(Schedule.spaced('10 seconds')), Effect.forkScoped);

  const read = (stream: typeof child.stdout) =>
    stream.pipe(
      Stream.tap((chunk) => log.writeAll(chunk)),
      Stream.decodeText,
      Stream.splitLines,
      Stream.runForEach((line) =>
        Effect.sync(() => {
          lineCount++;
          c.onLine(stripVTControlCharacters(line).trimEnd());
        }),
      ),
    );
  const [status] = yield* Effect.all([child.exitStatus, read(child.stdout), read(child.stderr)], { concurrency: 'unbounded' });
  return status._tag === 'Exited' ? status.code : 128;
}, Effect.scoped);

/** The end of a log, with a heading. */
export const lastLines = Effect.fnUntraced(function* (file: string, count: number) {
  const text = yield* Effect.orElseSucceed((yield* FileSystem).readFileString(file), () => '');
  return `--- last lines of ${file} ---\n${text.split('\n').slice(-count).join('\n')}`;
});

export type ManifestCheck = {
  outDir: string;
  platform: DevicePlatform;
  themes: string[];
  /** Appended to "The test wrote no manifest.json" when there is none. */
  missingHint: string;
  /** Printed when the manifest is empty and nothing else went wrong. */
  noStoriesWarning: string;
};

/** One line of the manifest.json that the test in an iOS or an Android app writes, or react-native/capture.ts. */
const deviceEntrySchema = Schema.Struct({ ...manifestEntrySchema.fields, platform: devicePlatformSchema });
export type DeviceEntry = typeof deviceEntrySchema.Type;
const decodeEntry = Schema.decodeUnknownResult(deviceEntrySchema);

function manifestOf(text: string): unknown[] {
  const manifest: unknown = JSON.parse(text);
  if (!Array.isArray(manifest)) throw new TypeError('not a JSON array');
  return manifest;
}

/**
 * Check the manifest.json a native test wrote to `outDir`: every entry names a story, the
 * platform and a theme, no story appears twice, and every file exists. Prints the summary and
 * the stories that failed to render. Adds what is wrong to `problems` (the capture's earlier
 * problems, e.g. a failed test run) and returns it: empty when the capture is good.
 */
export const checkManifest = Effect.fnUntraced(function* (c: ManifestCheck, problems: string[] = []) {
  const fs = yield* FileSystem;
  const manifestPath = path.join(c.outDir, 'manifest.json');
  let manifest: unknown[] = [];
  let isManifestRead = false;
  if (!(yield* fs.exists(manifestPath))) {
    problems.push(`The test wrote no manifest.json${c.missingHint}`);
  } else {
    const text = yield* fs.readFileString(manifestPath);
    const read = yield* Effect.result(Effect.try({ try: () => manifestOf(text), catch: messageOf }));
    if (Result.isSuccess(read)) {
      manifest = read.success;
      isManifestRead = true;
    } else {
      problems.push(`manifest.json is not a valid manifest: ${read.failure}`);
    }
  }

  const seen = new Map<string, DeviceEntry>();
  const failed: DeviceEntry[] = [];
  for (const [i, found] of manifest.entries()) {
    const where = `manifest.json[${i}]`;
    const fields = isRecord(found) ? found : {};
    const strings = ['id', 'title', 'name', 'theme'].filter((k) => typeof fields[k] !== 'string' || !fields[k]);
    if (strings.length) {
      problems.push(`${where} has no ${strings.join(', ')}: ${JSON.stringify(found)}`);
      continue;
    }
    const entry = decodeEntry(found);
    if (Result.isFailure(entry)) {
      problems.push(`${where} cannot be read: ${entry.failure.message}`);
      continue;
    }
    const m = entry.success;
    if (m.platform !== c.platform)
      problems.push(`${where} (${m.id}) has platform ${JSON.stringify(m.platform)}, expected "${c.platform}".`);
    const key = `${m.id}__${m.theme}`;
    const same = seen.get(key);
    if (same) {
      problems.push(
        `${where}: "${same.title} › ${same.name}" and "${m.title} › ${m.name}" have the same story id, ${m.id} (${m.theme}). ` +
          'An id keeps only the letters a-z and the digits of the title and the name: rename one of them so that these differ.',
      );
    }
    seen.set(key, m);
    if (m.file === null) {
      failed.push(m);
    } else if (path.basename(m.file) !== m.file || !(yield* fs.exists(path.join(c.outDir, m.file)))) {
      problems.push(`${where} (${m.id}, ${m.theme}) points at a missing file: ${JSON.stringify(m.file)}`);
    }
  }

  if (isManifestRead) {
    const captured = manifest.length - failed.length;
    console.log(
      `Captured ${captured}/${manifest.length} ${PLATFORM_LABEL[c.platform]} screenshots (themes: ${c.themes.join(', ')}), ${failed.length} failed -> ${c.outDir}`,
    );
  }
  for (const m of failed) console.error(`  ✗ ${m.title} › ${m.name} [${m.theme}]: ${m.error || 'no error message'}`);
  if (failed.length) problems.push(`${failed.length} stor${failed.length === 1 ? 'y' : 'ies'} failed to render.`);
  if (!manifest.length && !problems.length) console.warn(c.noStoriesWarning);
  return problems;
});
