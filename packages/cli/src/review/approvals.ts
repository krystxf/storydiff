// Where the approvals of `storydiff --review` are kept, and how they are read and written.

import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import * as Option from 'effect/Option';
import * as Schema from 'effect/Schema';

import { isRunning } from '../processes.ts';
import { isRecord } from '../report-check.ts';
import { attempt } from '../runtime.ts';

const approvalSchema = Schema.Struct({ key: Schema.String, at: Schema.String });
export type Approval = typeof approvalSchema.Type;
const rejectionSchema = Schema.Struct({
  key: Schema.String,
  title: Schema.String,
  name: Schema.String,
  theme: Schema.String,
  reason: Schema.String,
  at: Schema.String,
  /** The review run that rejected it (its process, and an id of the run): while that run goes on, a run
   *  that starts next to it on the same repository leaves its rejections be. */
  pid: Schema.optionalKey(Schema.Finite),
  run: Schema.optionalKey(Schema.String),
});
type Rejection = typeof rejectionSchema.Type;
type ApprovalsFile = {
  version: 1;
  approved: Record<string, Approval>;
  /** The last review run's rejections, for tools to read. Rejections are not carried to the next run. */
  lastRejected?: Rejection[];
};

type Stored = { approved: Record<string, Approval>; lastRejected: Rejection[] };
const decodeApproval = Schema.decodeUnknownOption(approvalSchema);
const decodeRejection = Schema.decodeUnknownOption(rejectionSchema);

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
    entries.flatMap(([look, a]) => Option.toArray(decodeApproval(a)).map((approval) => [look, approval])),
  );
  const rejected = Array.isArray(parsed.lastRejected) ? parsed.lastRejected : [];
  const lastRejected = rejected.flatMap((r) => Option.toArray(decodeRejection(r)));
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

/**
 * One file per checkout, in a folder of the user's own: <state folder>/<12 hex of sha256(repo path)>/approvals.json.
 * Getting it makes the folders private (0700; not a STORYDIFF_STATE_DIR that was there before). Fails when a
 * folder belongs to another user.
 */
export const approvalsPath = (repoRoot: string) =>
  attempt(() => {
    const id = crypto.createHash('sha256').update(path.resolve(repoRoot)).digest('hex').slice(0, 12);
    const root = stateFolder(process.platform, process.env, os.homedir());
    // One named with STORYDIFF_STATE_DIR may hold other things, for other people. The repository's folder in it is private.
    privateFolder(root, { keepMode: Boolean(process.env.STORYDIFF_STATE_DIR) });
    privateFolder(path.join(root, id));
    return path.join(root, id, 'approvals.json');
  });

/**
 * A review run starts with no rejections on record: the last run's are dropped. Only those of another
 * review still running on the repository stay, unless they are of a capture this run asks about
 * (`items`): this run's decision is the newer one.
 */
export const resetRejections = (file: string, items: readonly { key: string }[] = [], run = '') =>
  attempt(() => {
    if (!fs.existsSync(file)) return;
    const stored = readStored(file);
    const asked = new Set(items.map((i) => i.key));
    const running = stored.lastRejected.filter((r) => r.run && r.run !== run && r.pid && isRunning(r.pid) && !asked.has(r.key));
    writeApprovals(file, stored.approved, running);
  });
