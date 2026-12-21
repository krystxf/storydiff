// Local review for `storydiff --review`: where approvals are saved, and the small HTTP server that
// shows the report and takes the approvals. Nothing here leaves 127.0.0.1.
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

export interface Approval {
  key: string;
  at: string;
}
export interface Rejection {
  key: string;
  title: string;
  name: string;
  theme: string;
  reason: string;
  at: string;
}
interface ApprovalsFile {
  version: 1;
  approved: Record<string, Approval>;
  /** The last review run's rejections, for tools to read. Rejections are not carried to the next run. */
  lastRejected?: Rejection[];
}

/** One file per repository, in the temp folder: <tmp>/storydiff/<12 hex of sha256(repo path)>/approvals.json */
export function approvalsPath(repoRoot: string): string {
  const id = crypto.createHash('sha256').update(path.resolve(repoRoot)).digest('hex').slice(0, 12);
  return path.join(os.tmpdir(), 'storydiff', id, 'approvals.json');
}

export function readApprovals(file: string): Record<string, Approval> {
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8')) as Partial<ApprovalsFile>;
    return parsed.version === 1 && parsed.approved && typeof parsed.approved === 'object' ? parsed.approved : {};
  } catch {
    return {}; // missing or unreadable: nothing is approved
  }
}

/** Atomic: write a temp file next to it, then rename over it. */
export function writeApprovals(file: string, approved: Record<string, Approval>, lastRejected: Rejection[] = []): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify({ version: 1, approved, lastRejected } satisfies ApprovalsFile, null, 2));
  fs.renameSync(tmp, file);
}

export interface ReviewItem {
  look: string;
  key: string;
  title: string;
  name: string;
  theme: string;
}
export type Ended = 'approved' | 'submitted';

/** A review run starts with no rejections on record. */
export function resetRejections(file: string): void {
  if (fs.existsSync(file)) writeApprovals(file, readApprovals(file), []);
}

export interface ReviewResult {
  approved: ReviewItem[];
  rejected: { item: ReviewItem; reason: string }[];
  undecided: ReviewItem[];
}

const label = (i: ReviewItem): string => `${i.title} › ${i.name} (${i.theme})`;

/** The result as text for a terminal, a git hook and the AI agent that reads its output: the
 *  rejections with their reasons, what was not reviewed, and what was approved. Empty sections are left out. */
export function formatResult(r: ReviewResult): string {
  const sections: string[] = [];
  if (r.rejected.length) {
    const lines = r.rejected.map(({ item, reason }) => {
      const text = (reason.trim() || '(no reason given)').split(/\r?\n/).map((l) => `      ${l}`);
      return `  ✗ ${label(item)}\n${text.join('\n')}`;
    });
    sections.push(`Rejected:\n${lines.join('\n')}`);
  }
  if (r.undecided.length) sections.push(`Not reviewed:\n${r.undecided.map((i) => `  ? ${label(i)}`).join('\n')}`);
  if (r.approved.length) sections.push(`Approved:\n${r.approved.map((i) => `  ✓ ${label(i)}`).join('\n')}`);
  return sections.join('\n\n');
}

/** "11 approved, 2 rejected, 1 not reviewed" (the last part only when something is not reviewed). */
export function summary(r: ReviewResult): string {
  return `${r.approved.length} approved, ${r.rejected.length} rejected${r.undecided.length ? `, ${r.undecided.length} not reviewed` : ''}`;
}

interface ReviewOptions {
  html: string;
  items: ReviewItem[];
  token: string;
  file: string;
  port?: number;
}
export interface ReviewServer {
  url: string;
  /** Resolves when everything is approved or the reviewer rejected. */
  ended: Promise<Ended>;
  /** Where the review stands right now. */
  result(): ReviewResult;
  close(): Promise<void>;
}

const MAX_BODY = 16 * 1024;
const MAX_REASON = 2000;

export function startReview(opts: ReviewOptions): Promise<ReviewServer> {
  const known = new Map(opts.items.map((i) => [i.look, i]));
  const total = known.size;
  let saved = readApprovals(opts.file);
  let rejected: Record<string, { reason: string; at: string }> = {};
  resetRejections(opts.file);
  let endedWith: Ended | null = null;
  let finish!: (e: Ended) => void;
  const ended = new Promise<Ended>((resolve) => (finish = resolve));
  const clients = new Set<http.ServerResponse>();
  let port = 0;

  const approvedLooks = (): string[] => [...known.keys()].filter((l) => l in saved);
  const snapshot = () => {
    const approved = approvedLooks();
    const reasons = Object.fromEntries(Object.entries(rejected).map(([look, r]) => [look, r.reason]));
    return { approved, rejected: reasons, total, remaining: total - approved.length - Object.keys(rejected).length, ended: endedWith };
  };
  function broadcast(): void {
    const data = `event: state\ndata: ${JSON.stringify(snapshot())}\n\n`;
    for (const c of clients) c.write(data);
  }
  function end(how: Ended): void {
    if (endedWith) return;
    endedWith = how;
    broadcast();
    finish(how);
  }
  const rejections = (): { item: ReviewItem; reason: string }[] =>
    opts.items.filter((i) => i.look in rejected).map((item) => ({ item, reason: rejected[item.look].reason }));
  const result = (): ReviewResult => ({
    approved: opts.items.filter((i) => i.look in saved),
    rejected: rejections(),
    undecided: opts.items.filter((i) => !(i.look in saved) && !(i.look in rejected)),
  });
  function save(): void {
    const lastRejected = rejections().map(({ item, reason }) => ({
      key: item.key, title: item.title, name: item.name, theme: item.theme, reason, at: rejected[item.look].at,
    }));
    writeApprovals(opts.file, saved, lastRejected);
    broadcast();
    // Everything approved: nothing left to say. Anything else waits for "Submit review".
    if (total > 0 && approvedLooks().length === total) end('approved');
  }
  function set(look: string, decision: 'approved' | 'rejected' | null, reason = ''): void {
    const at = new Date().toISOString();
    saved = { ...saved };
    delete saved[look];
    rejected = { ...rejected };
    delete rejected[look];
    if (decision === 'approved') saved[look] = { key: known.get(look)!.key, at };
    if (decision === 'rejected') rejected[look] = { reason, at };
  }

  const send = (res: http.ServerResponse, status: number, body: unknown): void => {
    res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' });
    res.end(JSON.stringify(body));
  };
  const hostOk = (host: string | undefined): boolean => host === `127.0.0.1:${port}` || host === `localhost:${port}`;
  const tokenOk = (given: string | string[] | undefined): boolean => {
    if (typeof given !== 'string') return false;
    const a = Buffer.from(given);
    const b = Buffer.from(opts.token);
    return a.length === b.length && crypto.timingSafeEqual(a, b);
  };
  function readBody(req: http.IncomingMessage): Promise<unknown> {
    return new Promise((resolve, reject) => {
      let size = 0;
      const chunks: Buffer[] = [];
      req.on('data', (c: Buffer) => {
        size += c.length;
        if (size > MAX_BODY) {
          reject(new Error('too large'));
          req.destroy();
        } else chunks.push(c);
      });
      req.on('end', () => {
        try {
          resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {});
        } catch (e) {
          reject(e);
        }
      });
      req.on('error', reject);
    });
  }

  const server = http.createServer(async (req, res) => {
    try {
      // A page on another site can reach 127.0.0.1 too (and DNS can be pointed here): only our own origin is served.
      if (!hostOk(req.headers.host)) return send(res, 403, { error: 'Forbidden host' });
      const url = new URL(req.url ?? '/', `http://127.0.0.1:${port}`);
      const post = req.method === 'POST';
      if (post) {
        if (req.headers.origin && !hostOk(req.headers.origin.replace(/^https?:\/\//, ''))) return send(res, 403, { error: 'Forbidden origin' });
        if (!tokenOk(req.headers['x-storydiff-token'])) return send(res, 403, { error: 'Missing or wrong token' });
        if (!String(req.headers['content-type'] ?? '').startsWith('application/json')) return send(res, 415, { error: 'Send JSON' });
      } else if (req.method !== 'GET') {
        return send(res, 405, { error: 'Method not allowed' });
      }

      if (!post && url.pathname === '/') {
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' });
        return void res.end(opts.html);
      }
      if (!post && url.pathname === '/api/state') return send(res, 200, snapshot());
      if (!post && url.pathname === '/api/events') {
        res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', connection: 'keep-alive' });
        res.write(`event: state\ndata: ${JSON.stringify(snapshot())}\n\n`);
        clients.add(res);
        req.on('close', () => clients.delete(res));
        return;
      }
      if (post && url.pathname.startsWith('/api/')) {
        if (endedWith) return send(res, 409, { error: 'The review has ended' });
        const body = (await readBody(req)) as { look?: unknown; decision?: unknown; reason?: unknown };
        if (url.pathname === '/api/decide') {
          const { look, decision, reason } = body;
          if (typeof look !== 'string' || !known.has(look)) return send(res, 400, { error: 'Unknown change' });
          if (decision !== 'approved' && decision !== 'rejected' && decision !== null) return send(res, 400, { error: 'Unknown decision' });
          if (reason !== undefined && typeof reason !== 'string') return send(res, 400, { error: 'The reason must be text' });
          set(look, decision, (reason ?? '').slice(0, MAX_REASON));
          save();
          return send(res, 200, snapshot());
        }
        if (url.pathname === '/api/submit') {
          end('submitted');
          return send(res, 200, snapshot());
        }
        if (url.pathname === '/api/approve-all') {
          // Only what is still undecided: a rejection stays a rejection.
          for (const look of known.keys()) if (!(look in saved) && !(look in rejected)) set(look, 'approved');
          save();
          return send(res, 200, snapshot());
        }
      }
      send(res, 404, { error: 'Not found' });
    } catch {
      if (!res.headersSent) send(res, 400, { error: 'Bad request' });
      else res.end();
    }
  });

  return new Promise((resolve, reject) => {
    server.once('error', reject);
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

// ---- the built Storybooks, on a second port --------------------------------------------------

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.map': 'application/json', '.txt': 'text/plain; charset=utf-8',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon', '.webp': 'image/webp', '.avif': 'image/avif', '.woff2': 'font/woff2', '.woff': 'font/woff',
  '.ttf': 'font/ttf', '.otf': 'font/otf', '.wasm': 'application/wasm', '.mp3': 'audio/mpeg', '.mp4': 'video/mp4', '.webm': 'video/webm',
};

/** Put into a build's iframe.html as it is served: the story's root at the page's top left, as in its snapshot. */
const LIVE_STYLE = '<style id="storydiff-live">html,body{margin:0!important;padding:0!important}</style>';

export interface StaticServer {
  port: number;
  close(): void;
}

/**
 * Serves built Storybooks as /head/... and /base/... on 127.0.0.1. This is a different origin from the
 * review server (another port), so story code cannot read the review token or call the review API.
 * Static files only: no directory listing, no path outside the build directory.
 */
export function startStatic(roots: { head: string; base?: string }): Promise<StaticServer> {
  const dirs: Record<string, string> = { head: path.resolve(roots.head) };
  if (roots.base) dirs.base = path.resolve(roots.base);
  let port = 0;
  const server = http.createServer((req, res) => {
    const fail = (status: number): void => {
      res.writeHead(status, { 'content-type': 'text/plain' });
      res.end(status === 403 ? 'Forbidden' : 'Not found');
    };
    try {
      if (req.method !== 'GET' && req.method !== 'HEAD') return fail(405);
      if (req.headers.host !== `127.0.0.1:${port}` && req.headers.host !== `localhost:${port}`) return fail(403);
      const pathname = decodeURIComponent(new URL(req.url ?? '/', `http://127.0.0.1:${port}`).pathname);
      const [, which, ...rest] = pathname.split('/');
      const root = Object.hasOwn(dirs, which) ? dirs[which] : undefined;
      if (!root || pathname.includes('\0')) return fail(404);
      const file = path.resolve(root, rest.join('/'));
      if (file !== root && !file.startsWith(root + path.sep)) return fail(403);
      const stat = fs.statSync(file, { throwIfNoEntry: false });
      if (!stat?.isFile()) return fail(404);
      if (rest.length === 1 && rest[0] === 'iframe.html') {
        // The page a story runs in. The report shows a story at the size of its root, with no margin or
        // padding around it (Storybook's "padded" layout), as capture.mts screenshots it: the same here.
        const html = fs.readFileSync(file, 'utf8');
        const head = html.search(/<\/head>/i);
        const at = head >= 0 ? head : (/^\s*<!doctype[^>]*>/i.exec(html)?.[0].length ?? 0); // after the doctype: no quirks mode
        const page = html.slice(0, at) + LIVE_STYLE + html.slice(at);
        res.writeHead(200, { 'content-type': MIME['.html'], 'content-length': Buffer.byteLength(page), 'x-content-type-options': 'nosniff', 'cache-control': 'no-store' });
        return void res.end(req.method === 'HEAD' ? undefined : page);
      }
      res.writeHead(200, { 'content-type': MIME[path.extname(file).toLowerCase()] ?? 'application/octet-stream', 'content-length': stat.size, 'x-content-type-options': 'nosniff' });
      if (req.method === 'HEAD') return void res.end();
      fs.createReadStream(file).on('error', () => res.destroy()).pipe(res);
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
