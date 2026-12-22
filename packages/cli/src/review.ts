// Local review for `storydiff --review`: where approvals are saved, and the small HTTP server that
// shows the report and takes the approvals. The servers listen on 127.0.0.1 only and nothing is sent
// anywhere; the page itself loads one stylesheet and font from Google Fonts (the wordmark).

import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { stripVTControlCharacters } from 'node:util';

import { LIVE_HEAD } from './live-frame.ts';
import type { CaptureError, ReviewState } from './report-data.ts';
import { isRunning } from './signals.ts';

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

/** The approvals file as it is on disk: its well-formed entries only. Missing, unreadable or corrupt: empty. */
function readStored(file: string): Stored {
  const empty: Stored = { approved: {}, lastRejected: [] };
  let text: string;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'ENOENT')
      warnOnce(`cannot read ${file} (${(e as Error).message}): nothing counts as approved.`);
    return empty;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    parsed = undefined;
  }
  if (!isRecord(parsed) || parsed.version !== 1 || !isRecord(parsed.approved)) {
    warnOnce(`${file} is not an approvals file storydiff can read: nothing counts as approved, and it is replaced at the next decision.`);
    return empty;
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

export function readApprovals(file: string): Record<string, Approval> {
  return readStored(file).approved;
}

/** Atomic: write a temp file next to it, then rename over it. Only this user can read it (0600). */
function writeApprovals(file: string, approved: Record<string, Approval>, lastRejected: Rejection[] = []): void {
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
 * One file per repository, in a folder of the user's own: <state folder>/<12 hex of sha256(repo path)>/approvals.json.
 * Getting it makes the folders private (0700; not a STORYDIFF_STATE_DIR that was there before) and moves the
 * approvals of the old temp folder in, so removing the file forgets the approvals in both places. Throws when a
 * folder belongs to another user.
 */
export function approvalsPath(repoRoot: string): string {
  const id = crypto.createHash('sha256').update(path.resolve(repoRoot)).digest('hex').slice(0, 12);
  const root = stateFolder(process.platform, process.env, os.homedir());
  // One named with STORYDIFF_STATE_DIR may hold other things, for other people. The repository's folder in it is private.
  privateFolder(root, { keepMode: Boolean(process.env.STORYDIFF_STATE_DIR) });
  privateFolder(path.join(root, id));
  const file = path.join(root, id, 'approvals.json');
  moveOldApprovals(oldApprovalsPath(id), file);
  return file;
}

/** One capture to review: a story in one theme, by what it looks like (`look`). */
export type ReviewItem = {
  look: string;
  key: string;
  title: string;
  name: string;
  theme: string;
  /** The Storybook id of the story (a review.json from before 0.4 has none: it is read from the key). */
  id?: string;
};
type Ended = 'approved' | 'submitted';

/**
 * A review run starts with no rejections on record: the last run's are dropped. Only those of another
 * review still running on the repository stay, unless they are of a capture this run asks about
 * (`keys`): this run's decision is the newer one.
 */
export function resetRejections(file: string, keys: string[] = [], run = ''): void {
  if (!fs.existsSync(file)) return;
  const stored = readStored(file);
  const asked = new Set(keys);
  const running = stored.lastRejected.filter((r) => r.run && r.run !== run && r.pid && isRunning(r.pid) && !asked.has(r.key));
  writeApprovals(file, stored.approved, running);
}

/** A story to decide: every capture of it that changed (one per theme). It is decided as a whole. */
export type StoryReview = {
  id: string;
  title: string;
  name: string;
  /** The themes it changed in, in the order of the captures. */
  themes: string[];
  items: ReviewItem[];
};
export type StoryResults = {
  /** Every changed capture of the story is approved (at the pixels it has now). */
  approved: StoryReview[];
  /** A capture of the story is rejected. The reason is the story's (each of its captures keeps a copy). */
  rejected: (StoryReview & { reason: string })[];
  /** Neither: never decided, or a theme changed again after the story was approved. */
  undecided: StoryReview[];
};
export type ReviewResult = {
  /** Per capture, as approvals are stored. */
  approved: ReviewItem[];
  rejected: { item: ReviewItem; reason: string }[];
  undecided: ReviewItem[];
  /** Per story: what the reviewer decides, and what is counted. */
  stories: StoryResults;
};

/** The story a capture belongs to: its Storybook id. */
const storyId = (i: ReviewItem): string => i.id || (i.key.endsWith(`__${i.theme}`) ? i.key.slice(0, -(i.theme.length + 2)) : i.key);

/** The captures grouped by story, in the order the stories first appear. */
export function groupStories(items: ReviewItem[]): StoryReview[] {
  const stories = new Map<string, StoryReview>();
  for (const i of items) {
    const id = storyId(i);
    const story = stories.get(id) ?? { id, title: i.title, name: i.name, themes: [], items: [] };
    story.items.push(i);
    if (!story.themes.includes(i.theme)) story.themes.push(i.theme);
    stories.set(id, story);
  }
  return [...stories.values()];
}

/** Each story's decision from its captures': rejected when one is rejected, approved when all are approved. */
export function decideStories(
  items: ReviewItem[],
  approved: (i: ReviewItem) => boolean,
  reason: (i: ReviewItem) => string | undefined,
): StoryResults {
  const out: StoryResults = { approved: [], rejected: [], undecided: [] };
  for (const story of groupStories(items)) {
    const reasons = story.items.map(reason).filter((r): r is string => r !== undefined);
    if (reasons.length) out.rejected.push({ ...story, reason: reasons.find((r) => r.trim()) ?? '' });
    else if (story.items.every(approved)) out.approved.push(story);
    else out.undecided.push(story);
  }
  return out;
}

/**
 * Text from the branch (story titles, names and errors) or the page (reasons) made safe for a terminal: escape
 * sequences (a colour, a window title) are left out; other control characters (C0, C1: a line break, a carriage
 * return, a lone ESC) and the bidirectional overrides and isolates (U+202A-202E, U+2066-2069), which reorder what
 * is shown, become one space. Otherwise a story named "x\n\nAll 5 stories approved" would print a block that never happened.
 */
// oxlint-disable-next-line no-control-regex -- matching control characters is the point.
const UNSAFE = /[\u0000-\u001f\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069]+/g;
export const printable = (text: string): string => stripVTControlCharacters(text).replace(UNSAFE, ' ');

/** "UI/Card › Default", with the story's themes in brackets when the run has several: "UI/Card › Default (dark, light)". */
const label = (s: Pick<StoryReview, 'title' | 'name' | 'themes'>, shouldNameThemes: boolean): string =>
  printable(`${s.title} › ${s.name}${shouldNameThemes ? ` (${s.themes.join(', ')})` : ''}`);
export const plural = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`;

/** The result as text for a terminal, a git hook and the AI agent that reads its output: the rejected
 *  stories with their reasons, what was not reviewed, and what was approved, each story once. Empty sections
 *  are left out. `shouldNameThemes`: name the themes (the run captured more than one); by default when the captures have several. */
export function formatResult(r: ReviewResult, shouldNameThemes?: boolean): string {
  const all = [...r.approved, ...r.rejected.map((x) => x.item), ...r.undecided];
  const areThemesNamed = shouldNameThemes ?? new Set(all.map((i) => i.theme)).size > 1;
  const s = r.stories;
  const sections: string[] = [];
  if (s.rejected.length) {
    const lines = s.rejected.map((story) => {
      // The reason's own line breaks stay lines of their own, each indented under the story.
      const text = (story.reason.trim() || '(no reason given)').split(/\r\n|\r|\n/).map((l) => `      ${printable(l)}`);
      return `  ✗ ${label(story, areThemesNamed)}\n${text.join('\n')}`;
    });
    sections.push(`Rejected:\n${lines.join('\n')}`);
  }
  if (s.undecided.length) sections.push(`Not reviewed:\n${s.undecided.map((x) => `  ? ${label(x, areThemesNamed)}`).join('\n')}`);
  if (s.approved.length) sections.push(`Approved:\n${s.approved.map((x) => `  ✓ ${label(x, areThemesNamed)}`).join('\n')}`);
  return sections.join('\n\n');
}

/** The failures, as the page lists them: a story once for each reason, with the themes it failed in for that reason. */
function groupErrors(errors: readonly CaptureError[]): (Pick<CaptureError, 'title' | 'name' | 'error'> & { themes: string[] })[] {
  const failures = new Map<string, ReturnType<typeof groupErrors>[number]>();
  for (const { id, title, name, theme, side, error } of errors) {
    const key = [id, side, error].join('\0');
    const known = failures.get(key);
    if (known) known.themes.push(theme);
    else failures.set(key, { title, name, error, themes: [theme] });
  }
  return [...failures.values()];
}

/** The section of the printed result that names the stories that could not be captured, with the first line of why. */
export function formatErrors(errors: readonly CaptureError[], shouldNameThemes: boolean): string {
  const lines = groupErrors(errors).map((s) => `  ! ${label(s, shouldNameThemes)}\n      ${printable(s.error.split('\n')[0])}`);
  return lines.length ? `Could not be captured:\n${lines.join('\n')}` : '';
}

/** "3 of 7 stories decided (2 approved, 1 rejected, 4 not reviewed)": the last part only when something is not reviewed. */
export function summary(r: ReviewResult): string {
  const s = r.stories;
  const total = s.approved.length + s.rejected.length + s.undecided.length;
  const counts = `${s.approved.length} approved, ${s.rejected.length} rejected${s.undecided.length ? `, ${s.undecided.length} not reviewed` : ''}`;
  return `${s.approved.length + s.rejected.length} of ${plural(total, 'story', 'stories')} decided (${counts})`;
}

/** What to do after a submitted review, by how it went: fix the rejected stories, finish the unreviewed ones, or both. */
export function closingLine(r: ReviewResult): string {
  const rejected = r.stories.rejected.length;
  const open = r.stories.undecided.length;
  if (rejected && open) {
    return `Fix the rejected stories, then run again to finish the review: ${open === 1 ? '1 story was' : `${open} stories were`} not reviewed. Approved stories stay approved; rejected and unreviewed ones are asked again.`;
  }
  if (open)
    return `${open === 1 ? '1 story was' : `${open} stories were`} not reviewed. Run again to finish: approved stories stay approved.`;
  if (rejected)
    return 'Fix the rejected changes and run again. Approved changes stay approved; rejected and unreviewed ones are asked again.';
  return '';
}

type ReviewOptions = {
  html: string;
  items: ReviewItem[];
  token: string;
  file: string;
  port?: number;
};
export type ReviewServer = {
  url: string;
  /** Resolves when everything is approved or the reviewer rejected. */
  ended: Promise<Ended>;
  /** Where the review stands right now. */
  result(): ReviewResult;
  close(): Promise<void>;
};

const MAX_BODY = 16 * 1024;
const MAX_REASON = 2000;

/** A request the API refuses, with the status to answer. */
class RequestError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

/**
 * The review page. No other page may frame it: a live story or a website that knows the port could
 * lay it, invisible, over something to click and have "Approve all" pressed. The rest of the policy
 * only takes what the page never uses (plugins, <base>, form posts, requests to other servers); a
 * snapshot's srcdoc frame inherits it, so images, fonts and styles stay open for the stories' own.
 */
const PAGE_HEADERS = {
  'content-type': 'text/html; charset=utf-8',
  'cache-control': 'no-store',
  'x-content-type-options': 'nosniff',
  'x-frame-options': 'DENY',
  'content-security-policy': "frame-ancestors 'none'; base-uri 'none'; object-src 'none'; form-action 'none'; connect-src 'self'",
};
/** The API's answers: data for the page on this origin only, never a document. */
const API_HEADERS = {
  'cache-control': 'no-store',
  'x-content-type-options': 'nosniff',
  'x-frame-options': 'DENY',
  'content-security-policy': "default-src 'none'; frame-ancestors 'none'",
  'cross-origin-resource-policy': 'same-origin',
};

/** Why the review server cannot listen on `port`, in words for whoever passed --port. */
function listenError(e: NodeJS.ErrnoException, port: number): Error {
  if (e.code === 'EADDRINUSE') return new Error(`port ${port} is in use: pass another --port, or leave it out to take a free one.`);
  if (e.code === 'EACCES') return new Error(`port ${port} cannot be used without more permissions: pass another --port.`);
  return e;
}

/**
 * Whether the review server will be able to listen on `port` of 127.0.0.1: rejects, saying why, when
 * it is taken. For an explicit --port, checked before the build and the screenshots, which take minutes.
 */
export function checkPort(port: number): Promise<void> {
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    return Promise.reject(new Error(`--port ${port} is not a port: pass a whole number from 1 to 65535.`));
  }
  return new Promise((resolve, reject) => {
    const probe = http.createServer();
    probe.once('error', (e) => reject(listenError(e, port)));
    probe.listen(port, '127.0.0.1', () => probe.close(() => resolve()));
  });
}

export function startReview(opts: ReviewOptions): Promise<ReviewServer> {
  // Decisions are stored per capture (by look), so that a later change in one theme asks about its story again.
  const known = new Map(opts.items.map((i) => [i.look, i]));
  const total = known.size;
  let saved = readApprovals(opts.file);
  let rejected: Record<string, { reason: string; at: string }> = {};
  const run = crypto.randomBytes(6).toString('hex');
  resetRejections(
    opts.file,
    opts.items.map((i) => i.key),
    run,
  );
  let endedWith: Ended | null = null;
  let finish!: (e: Ended) => void;
  const ended = new Promise<Ended>((resolve) => (finish = resolve));
  const clients = new Set<http.ServerResponse>();
  let port = 0;

  const approvedLooks = (): string[] => [...known.keys()].filter((l) => l in saved);
  /** Captures not approved now that were approved at other pixels before: they changed since. */
  const changedSince = (): string[] => {
    const keys = new Set(Object.values(saved).map((a) => a.key));
    return [...known.values()].filter((i) => !(i.look in saved) && keys.has(i.key)).map((i) => i.look);
  };
  let revision = 0;
  const snapshot = (): ReviewState => {
    const approved = approvedLooks();
    const reasons = Object.fromEntries(Object.entries(rejected).map(([look, r]) => [look, r.reason]));
    return {
      revision,
      approved,
      rejected: reasons,
      changedSince: changedSince(),
      total,
      remaining: total - approved.length - Object.keys(rejected).length,
      ended: endedWith,
    };
  };
  /** Send the state after a change to every open page. */
  function broadcast(): void {
    revision += 1;
    const data = `event: state\ndata: ${JSON.stringify(snapshot())}\n\n`;
    for (const c of clients) c.write(data);
  }
  function end(how: Ended): void {
    if (endedWith) return;
    endedWith = how;
    broadcast();
    finish(how);
  }
  const rejections = (from = rejected): { item: ReviewItem; reason: string }[] =>
    opts.items.filter((i) => i.look in from).map((item) => ({ item, reason: from[item.look].reason }));
  const result = (): ReviewResult => ({
    approved: opts.items.filter((i) => i.look in saved),
    rejected: rejections(),
    undecided: opts.items.filter((i) => !(i.look in saved) && !(i.look in rejected)),
    stories: decideStories(
      opts.items,
      (i) => i.look in saved,
      (i) => rejected[i.look]?.reason,
    ),
  });
  /** The decisions as they would be after a request: a copy, changed by `set` and taken by `save`. */
  type Draft = { saved: typeof saved; rejected: typeof rejected };
  const draft = (): Draft => ({ saved: { ...saved }, rejected: { ...rejected } });
  /** Decide a capture in a draft: approve it, reject it with a reason, or take its decision back (null). */
  function set(next: Draft, look: string, decision: 'approved' | { reason: string } | null): void {
    const at = new Date().toISOString();
    delete next.saved[look];
    delete next.rejected[look];
    if (decision === 'approved') next.saved[look] = { key: known.get(look)!.key, at };
    else if (decision) next.rejected[look] = { reason: decision.reason, at };
  }
  /**
   * Write the decisions on the captures a request changed (`touched`), then take them: when the file
   * cannot be written (no permission, a full disk, the folder removed) this throws and nothing changed,
   * here or in the open tabs. The file is read again first and only those captures change in it: another
   * review on the same repository (a second terminal, a hook) keeps the decisions it saved meanwhile.
   */
  function save(next: Draft, touched: string[]): void {
    const stored = readStored(opts.file);
    const approved = { ...stored.approved };
    for (const look of touched) {
      delete approved[look];
      if (look in next.saved) approved[look] = next.saved[look];
    }
    const keys = new Set(touched.map((look) => known.get(look)!.key));
    const ours = rejections(next.rejected)
      .filter(({ item }) => touched.includes(item.look))
      .map(({ item, reason }) => ({
        key: item.key,
        title: item.title,
        name: item.name,
        theme: item.theme,
        reason,
        at: next.rejected[item.look].at,
        pid: process.pid,
        run,
      }));
    writeApprovals(opts.file, approved, [...stored.lastRejected.filter((r) => !keys.has(r.key)), ...ours]);
    ({ saved, rejected } = next);
    broadcast();
    // Everything approved: nothing left to say. Anything else waits for "Submit review".
    if (total > 0 && approvedLooks().length === total) end('approved');
  }
  const send = (res: http.ServerResponse, status: number, body: unknown): void => {
    res.writeHead(status, { ...API_HEADERS, 'content-type': 'application/json' });
    res.end(JSON.stringify(body));
  };
  /** Save a request's decisions, and answer with the new state, or 500 with why they were not saved. */
  const saveOr500 = (res: http.ServerResponse, next: Draft, touched: string[]): void => {
    try {
      save(next, touched);
    } catch (e) {
      return send(res, 500, { error: `The decision could not be saved: ${(e as Error).message}` });
    }
    send(res, 200, snapshot());
  };

  const hostOk = (host: string | undefined): boolean => host === `127.0.0.1:${port}` || host === `localhost:${port}`;
  const tokenOk = (given: string | string[] | undefined): boolean => {
    if (typeof given !== 'string') return false;
    const a = Buffer.from(given);
    const b = Buffer.from(opts.token);
    return a.length === b.length && crypto.timingSafeEqual(a, b);
  };
  /** The JSON body of a request: at most MAX_BODY bytes (413), and an object (400). */
  function readBody(req: http.IncomingMessage): Promise<Record<string, unknown>> {
    return new Promise((resolve, reject) => {
      if (Number(req.headers['content-length'] ?? 0) > MAX_BODY) return reject(new RequestError(413, 'The request is too large'));
      let size = 0;
      const chunks: Buffer[] = [];
      req.on('data', (c: Buffer) => {
        size += c.length;
        if (size <= MAX_BODY) return void chunks.push(c);
        req.removeAllListeners('data');
        req.pause(); // the rest is never read: the connection is closed after the answer
        reject(new RequestError(413, 'The request is too large'));
      });
      req.on('end', () => {
        let body: unknown;
        try {
          body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {};
        } catch {
          return reject(new RequestError(400, 'Send valid JSON'));
        }
        if (typeof body === 'object' && body !== null && !Array.isArray(body)) resolve(body as Record<string, unknown>);
        else reject(new RequestError(400, 'Send a JSON object'));
      });
      req.on('error', reject);
    });
  }

  // Answers one request. It catches everything itself, so the server ignores the promise.
  const handleRequest = async (req: http.IncomingMessage, res: http.ServerResponse): Promise<void> => {
    try {
      // A page on another site can reach 127.0.0.1 too (and DNS can be pointed here): only our own origin is served.
      if (!hostOk(req.headers.host)) return send(res, 403, { error: 'Forbidden host' });
      const url = new URL(req.url ?? '/', `http://127.0.0.1:${port}`);
      const isPost = req.method === 'POST';
      if (isPost) {
        if (req.headers.origin && !hostOk(req.headers.origin.replace(/^https?:\/\//, '')))
          return send(res, 403, { error: 'Forbidden origin' });
        if (!tokenOk(req.headers['x-storydiff-token'])) return send(res, 403, { error: 'Missing or wrong token' });
        if (!String(req.headers['content-type'] ?? '').startsWith('application/json')) return send(res, 415, { error: 'Send JSON' });
      } else if (req.method !== 'GET' && req.method !== 'HEAD') {
        return send(res, 405, { error: 'Method not allowed' });
      }

      if (!isPost && url.pathname === '/') {
        // The page holds the token. The boundary is the browser: other sites, and the live stories on
        // their own origins, cannot read it. Not the computer: any local process can ask for this page,
        // as it can read your files, so another user on the machine is not kept out by the token.
        res.writeHead(200, PAGE_HEADERS);
        return void res.end(opts.html);
      }
      if (!isPost && url.pathname === '/api/state') return send(res, 200, snapshot());
      if (!isPost && url.pathname === '/api/events') {
        res.writeHead(200, { ...API_HEADERS, 'content-type': 'text/event-stream', connection: 'keep-alive' });
        if (req.method === 'HEAD') return void res.end(); // (Node sends no body for HEAD: this one has no end)
        res.write(`event: state\ndata: ${JSON.stringify(snapshot())}\n\n`);
        clients.add(res);
        req.on('close', () => clients.delete(res));
        return;
      }
      if (isPost && url.pathname.startsWith('/api/')) {
        if (endedWith) return send(res, 409, { error: 'The review has ended' });
        const body = await readBody(req);
        if (url.pathname === '/api/decide') {
          // A story is decided in all its themes at once: `looks` names its captures (`look`, when it has one).
          const { look, looks, decision, reason } = body;
          const which = looks !== undefined ? looks : [look];
          if (!Array.isArray(which) || !which.length || !which.every((l) => typeof l === 'string' && known.has(l)))
            return send(res, 400, { error: 'Unknown change' });
          if (decision !== 'approved' && decision !== 'rejected' && decision !== null) return send(res, 400, { error: 'Unknown decision' });
          if (reason !== undefined && typeof reason !== 'string') return send(res, 400, { error: 'The reason must be text' });
          // Its other themes would stay undecided, or be approved while this one is rejected, with nobody told.
          const partial = groupStories(opts.items).find(
            ({ items }) => items.some((i) => which.includes(i.look)) && !items.every((i) => which.includes(i.look)),
          );
          if (partial) {
            const { title, name, themes } = partial;
            return send(res, 400, { error: `Decide ${title} › ${name} in all its themes at once (${themes.join(', ')})` });
          }
          const next = draft();
          const taken = decision === 'rejected' ? { reason: (reason ?? '').slice(0, MAX_REASON) } : decision;
          for (const l of which as string[]) set(next, l, taken);
          return saveOr500(res, next, which as string[]);
        }
        if (url.pathname === '/api/submit') {
          end('submitted');
          return send(res, 200, snapshot());
        }
        if (url.pathname === '/api/approve-all') {
          // Only the stories still undecided: a rejected story stays rejected, in all its themes.
          const next = draft();
          const touched: string[] = [];
          for (const story of groupStories(opts.items)) {
            if (story.items.some((i) => i.look in rejected)) continue;
            for (const i of story.items) {
              if (i.look in saved) continue;
              set(next, i.look, 'approved');
              touched.push(i.look);
            }
          }
          return saveOr500(res, next, touched);
        }
      }
      send(res, 404, { error: 'Not found' });
    } catch (e) {
      if (res.headersSent) return void res.end();
      const status = e instanceof RequestError ? e.status : 400;
      // A body left unread is not read on: the connection goes with the answer.
      if (status === 413) res.setHeader('connection', 'close');
      send(res, status, { error: e instanceof RequestError ? e.message : 'Bad request' });
    }
  };
  const server = http.createServer((req, res) => void handleRequest(req, res));

  return new Promise((resolve, reject) => {
    server.once('error', (e) => reject(listenError(e, opts.port ?? 0)));
    server.listen(opts.port ?? 0, '127.0.0.1', () => {
      port = (server.address() as AddressInfo).port;
      resolve({
        url: `http://127.0.0.1:${port}/`,
        ended,
        result,
        close: () =>
          new Promise<void>((done) => {
            // Let the last event reach the open tabs, then drop them.
            setTimeout(() => {
              for (const c of clients) c.end();
              server.close(() => done());
              server.closeAllConnections();
            }, 150);
          }),
      });
    });
  });
}

// ---- bringing the terminal back to the front once the review is over (macOS, best effort) ----

const TERMINAL_APPS: Record<string, string> = {
  Apple_Terminal: 'Terminal',
  'iTerm.app': 'iTerm',
  ghostty: 'Ghostty',
  WezTerm: 'WezTerm',
  vscode: 'Visual Studio Code',
  WarpTerminal: 'Warp',
};

/** The app to activate for a TERM_PROGRAM (and LC_TERMINAL, which iTerm sets through tmux and ssh). */
export function terminalApp(termProgram?: string, lcTerminal?: string): string | undefined {
  if (termProgram && Object.hasOwn(TERMINAL_APPS, termProgram)) return TERMINAL_APPS[termProgram];
  if (lcTerminal === 'iTerm2') return 'iTerm';
  return undefined;
}

/** Activate the terminal that started the command. Every failure is ignored. */
export function focusTerminal(opts: { json: boolean; disabled: boolean }): void {
  try {
    if (process.platform !== 'darwin' || opts.disabled || process.env.STORYDIFF_NO_FOCUS === '1') return;
    if (!process.stdout.isTTY || (opts.json && !process.stdin.isTTY)) return;
    let program = process.env.TERM_PROGRAM;
    if (program === 'tmux') {
      const r = spawnSync('tmux', ['show-environment', 'TERM_PROGRAM'], { encoding: 'utf8', timeout: 2000 });
      program = r.status === 0 ? r.stdout.trim().replace(/^TERM_PROGRAM=/, '') : undefined;
    }
    const app = terminalApp(program, process.env.LC_TERMINAL);
    if (app) spawnSync('osascript', ['-e', `tell application "${app}" to activate`], { stdio: 'ignore', timeout: 2000 });
  } catch {
    // best effort
  }
}

// ---- the built Storybooks, each on a port of its own -------------------------------------------

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.cjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.map': 'application/json',
  '.txt': 'text/plain; charset=utf-8',
  '.xml': 'application/xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.webp': 'image/webp',
  '.avif': 'image/avif',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.eot': 'application/vnd.ms-fontobject',
  '.wasm': 'application/wasm',
  '.mp3': 'audio/mpeg',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.webmanifest': 'application/manifest+json',
};

export type StaticServer = {
  port: number;
  close(): void;
};

/**
 * Serves a built Storybook at the root of a port of its own on 127.0.0.1, as capture.ts does when it
 * takes the screenshots: a story that asks for /fonts/x.woff2 or /_next/... finds it here too. Each build
 * (head, base) gets its own port, and none is the review server's, so story code is another origin and
 * cannot read the review token or call the review API. Static files only: no directory listing, no path
 * outside the build directory, by a link neither.
 */
export function startStatic(dir: string): Promise<StaticServer> {
  const root = path.resolve(dir);
  let port = 0;
  const server = http.createServer((req, res) => {
    const fail = (status: number): void => {
      res.writeHead(status, { 'content-type': 'text/plain' });
      res.end(status === 403 ? 'Forbidden' : status === 405 ? 'Method not allowed' : 'Not found');
    };
    try {
      if (req.method !== 'GET' && req.method !== 'HEAD') return fail(405);
      if (req.headers.host !== `127.0.0.1:${port}` && req.headers.host !== `localhost:${port}`) return fail(403);
      // The query string (?id=..., a bundler's ?v=hash) is not part of the file.
      const pathname = decodeURIComponent(new URL(req.url ?? '/', `http://127.0.0.1:${port}`).pathname);
      if (pathname.includes('\0')) return fail(404);
      const rel = pathname === '/' ? 'index.html' : pathname.slice(1);
      const asked = path.resolve(root, rel);
      if (asked !== root && !asked.startsWith(root + path.sep)) return fail(403);
      // Where it really is: a link in the build (a file or a folder) can point anywhere on the disk.
      let file: string;
      let realRoot: string;
      try {
        file = fs.realpathSync(asked);
        realRoot = fs.realpathSync(root);
      } catch {
        return fail(404);
      }
      if (file !== realRoot && !file.startsWith(realRoot + path.sep)) return fail(403);
      const stat = fs.statSync(file, { throwIfNoEntry: false });
      if (!stat?.isFile()) return fail(404);
      if (rel === 'iframe.html') {
        // The page a story runs in. The report shows a story at the size of its root, with no margin or
        // padding around it (Storybook's "padded" layout), as capture.ts screenshots it: the same here.
        const html = fs.readFileSync(file, 'utf8');
        const head = html.search(/<\/head>/i);
        const at = head >= 0 ? head : (/^\s*<!doctype[^>]*>/i.exec(html)?.[0].length ?? 0); // after the doctype: no quirks mode
        const page = html.slice(0, at) + LIVE_HEAD + html.slice(at);
        res.writeHead(200, {
          'content-type': MIME['.html'],
          'content-length': Buffer.byteLength(page),
          'x-content-type-options': 'nosniff',
          'cache-control': 'no-store',
        });
        return void res.end(req.method === 'HEAD' ? undefined : page);
      }
      res.writeHead(200, {
        'content-type': MIME[path.extname(file).toLowerCase()] ?? 'application/octet-stream',
        'content-length': stat.size,
        'x-content-type-options': 'nosniff',
      });
      if (req.method === 'HEAD') return void res.end();
      fs.createReadStream(file)
        .on('error', () => res.destroy())
        .pipe(res);
    } catch {
      fail(400);
    }
  });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      port = (server.address() as AddressInfo).port;
      resolve({ port, close: () => void server.close() });
    });
  });
}
