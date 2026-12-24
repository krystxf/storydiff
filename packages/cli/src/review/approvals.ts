// Where the approvals of `storydiff --review` are kept, and how they are read and written.

import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { isRunning } from '../processes.ts';
import { attempt } from '../runtime.ts';

export type Approval = {
  key: string;
  at: string;
};
type Rejection = {
  key: string;
  title: string;
  name: string;
  theme: string;
  reason: string;
  at: string;
  /** The review run that rejected it (its process, and an id of the run): while that run goes on, a run
   *  that starts next to it on the same repository leaves its rejections be. */
  pid?: number;
  run?: string;
};
type ApprovalsFile = {
  version: 1;
  approved: Record<string, Approval>;
  /** The last review run's rejections, for tools to read. Rejections are not carried to the next run. */
  lastRejected?: Rejection[];
};

type Stored = { approved: Record<string, Approval>; lastRejected: Rejection[] };
const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const isApproval = (value: unknown): value is Approval => isRecord(value) && typeof value.key === 'string' && typeof value.at === 'string';
const isRejection = (value: unknown): value is Rejection =>
  isRecord(value) && ['key', 'title', 'name', 'theme', 'reason', 'at'].every((field) => typeof value[field] === 'string');

/** Each problem with a file is said once per run: the file is read on every decision. */
const warned = new Set<string>();
const warnOnce = (message: string): void => {
  if (warned.has(message)) return;
  warned.add(message);
  console.warn(`storydiff: ${message}`);
};

/**
 * The approvals file as it is on disk: its well-formed entries only, none when it is missing. Throws on
 * one that cannot be read or that another version wrote: taken as empty, it would be written over.
 */
export function readStored(file: string): Stored {
  let text: string;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch (e) {
    if (e instanceof Error && 'code' in e && e.code === 'ENOENT') return { approved: {}, lastRejected: [] };
    throw new Error(`${file} cannot be read (${e instanceof Error ? e.message : String(e)}). It was left as it is.`, { cause: e });
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    parsed = undefined;
  }
  if (!isRecord(parsed) || parsed.version !== 1 || !isRecord(parsed.approved)) {
    throw new Error(
      `${file} is not an approvals file this version of storydiff can read. It was left as it is: use the version that wrote it, or move or delete the file to start without approvals.`,
    );
  }
  const entries = Object.entries(parsed.approved);
  // (fromEntries defines each entry: a look named __proto__ cannot change the object's prototype)
  const approved: Record<string, Approval> = Object.fromEntries(
    entries.flatMap(([look, a]) => (isApproval(a) ? [[look, { key: a.key, at: a.at }]] : [])),
  );
  const rejected = Array.isArray(parsed.lastRejected) ? parsed.lastRejected : [];
  const lastRejected = rejected.filter(isRejection).map(({ key, title, name, theme, reason, at, pid, run }) => ({
    key,
    title,
    name,
    theme,
    reason,
    at,
    ...(typeof pid === 'number' && typeof run === 'string' && { pid, run }),
  }));
  const dropped = entries.length - Object.keys(approved).length + rejected.length - lastRejected.length;
  if (dropped) warnOnce(`ignored ${dropped} malformed ${dropped === 1 ? 'entry' : 'entries'} in ${file}.`);
  return { approved, lastRejected };
}

export const readApprovals = (file: string) => attempt(() => readStored(file).approved);

/** Atomic: write a temp file next to it, then rename over it. Only this user can read it (0600). */
export function writeApprovals(file: string, approved: Record<string, Approval>, lastRejected: Rejection[] = []): void {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const tmp = `${file}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  try {
    fs.writeFileSync(tmp, JSON.stringify({ version: 1, approved, lastRejected } satisfies ApprovalsFile, null, 2), { mode: 0o600 });
    fs.renameSync(tmp, file);
  } catch (e) {
    fs.rmSync(tmp, { force: true });
    throw e;
  }
}

/**
 * Where storydiff keeps what it remembers for a user: a folder of the user's own, not the shared temp
 * folder (there another user could replace the approvals, and cleaners and reboots erase them).
 * STORYDIFF_STATE_DIR takes its place (the tests use a folder of their own).
 */
export function stateFolder(platform: NodeJS.Platform, env: NodeJS.ProcessEnv, home: string): string {
  if (env.STORYDIFF_STATE_DIR) return path.resolve(env.STORYDIFF_STATE_DIR);
  if (platform === 'win32') return path.join(env.LOCALAPPDATA || path.join(home, 'AppData', 'Local'), 'storydiff');
  if (platform === 'darwin') return path.join(home, 'Library', 'Application Support', 'storydiff');
  const xdg = env.XDG_STATE_HOME; // the XDG spec: a relative path is to be ignored
  return path.join(xdg && path.isAbsolute(xdg) ? xdg : path.join(home, '.local', 'state'), 'storydiff');
}

/**
 * Make `dir` a folder only this user can open (0700). One that belongs to another user is refused. With
 * `keepMode` a folder that is there already keeps its permissions: it is not storydiff's own.
 */
function privateFolder(dir: string, { keepMode = false } = {}): void {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  if (typeof process.getuid !== 'function') return; // Windows: the folder is in the user's own profile
  const stat = fs.statSync(dir);
  if (!stat.isDirectory()) throw new Error(`${dir} is not a folder.`);
  if (stat.uid !== process.getuid()) {
    throw new Error(`${dir} belongs to another user (uid ${stat.uid}): approvals are kept only in a folder of your own.`);
  }
  if (stat.mode & 0o077 && !keepMode) fs.chmodSync(dir, 0o700);
}

/** Where approvals were kept before: the temp folder, which other users may write to. */
const oldApprovalsPath = (id: string): string => path.join(os.tmpdir(), 'storydiff', id, 'approvals.json');

/**
 * Move the approvals from the old place to `file` when it has none yet, then remove the old file. A file
 * there that is not this user's (or not a file) is left alone: it may have been put there to approve.
 */
function moveOldApprovals(old: string, file: string): void {
  const stat = fs.lstatSync(old, { throwIfNoEntry: false });
  if (!stat?.isFile() || (typeof process.getuid === 'function' && stat.uid !== process.getuid())) return;
  if (!fs.existsSync(file)) {
    const stored = readStored(old);
    if (Object.keys(stored.approved).length || stored.lastRejected.length) writeApprovals(file, stored.approved, stored.lastRejected);
  }
  fs.rmSync(old, { force: true });
  try {
    fs.rmdirSync(path.dirname(old)); // the repository's old folder, when nothing else is in it
  } catch {
    // not empty: left as it is
  }
}

/**
 * One file per checkout, in a folder of the user's own: <state folder>/<12 hex of sha256(repo path)>/approvals.json.
 * Getting it makes the folders private (0700; not a STORYDIFF_STATE_DIR that was there before) and moves the
 * approvals of the old temp folder in, so removing the file forgets the approvals in both places. Fails when a
 * folder belongs to another user.
 */
export const approvalsPath = (repoRoot: string) =>
  attempt(() => {
    const id = crypto.createHash('sha256').update(path.resolve(repoRoot)).digest('hex').slice(0, 12);
    const root = stateFolder(process.platform, process.env, os.homedir());
    // One named with STORYDIFF_STATE_DIR may hold other things, for other people. The repository's folder in it is private.
    privateFolder(root, { keepMode: Boolean(process.env.STORYDIFF_STATE_DIR) });
    privateFolder(path.join(root, id));
    const file = path.join(root, id, 'approvals.json');
    moveOldApprovals(oldApprovalsPath(id), file);
    return file;
  });

/**
 * A review run starts with no rejections on record: the last run's are dropped. Only those of another
 * review still running on the repository stay, unless they are of a capture this run asks about
 * (`keys`): this run's decision is the newer one.
 */
export const resetRejections = (file: string, keys: string[] = [], run = '') =>
  attempt(() => {
    if (!fs.existsSync(file)) return;
    const stored = readStored(file);
    const asked = new Set(keys);
    const running = stored.lastRejected.filter((r) => r.run && r.run !== run && r.pid && isRunning(r.pid) && !asked.has(r.key));
    writeApprovals(file, stored.approved, running);
  });
