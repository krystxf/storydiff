// Local review for `storydiff --review`: where approvals are saved, and the small HTTP server that
// shows the report and takes the approvals. Nothing here leaves 127.0.0.1.
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';

export interface Approval {
  key: string;
  at: string;
}
interface ApprovalsFile {
  version: 1;
  approved: Record<string, Approval>;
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
export function writeApprovals(file: string, approved: Record<string, Approval>): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify({ version: 1, approved } satisfies ApprovalsFile, null, 2));
  fs.renameSync(tmp, file);
}

export interface ReviewItem {
  look: string;
  key: string;
}
export type Ended = 'approved' | 'rejected';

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
  /** How many of this run's changes are approved right now. */
  approvedCount(): number;
  close(): Promise<void>;
}

const MAX_BODY = 16 * 1024;

export function startReview(opts: ReviewOptions): Promise<ReviewServer> {
  const known = new Map(opts.items.map((i) => [i.look, i.key]));
  const total = known.size;
  let saved = readApprovals(opts.file);
  let endedWith: Ended | null = null;
  let finish!: (e: Ended) => void;
  const ended = new Promise<Ended>((resolve) => (finish = resolve));
  const clients = new Set<http.ServerResponse>();
  let port = 0;

  const approvedLooks = (): string[] => [...known.keys()].filter((l) => l in saved);
  const snapshot = () => {
    const approved = approvedLooks();
    return { approved, total, remaining: total - approved.length, ended: endedWith };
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
  function save(): void {
    writeApprovals(opts.file, saved);
    broadcast();
    if (total > 0 && approvedLooks().length === total) end('approved');
  }
  function set(look: string, on: boolean): void {
    if (on) saved = { ...saved, [look]: { key: known.get(look)!, at: new Date().toISOString() } };
    else {
      saved = { ...saved };
      delete saved[look];
    }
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
        const body = (await readBody(req)) as { look?: unknown; approved?: unknown };
        if (url.pathname === '/api/approve') {
          if (typeof body.look !== 'string' || !known.has(body.look) || typeof body.approved !== 'boolean') {
            return send(res, 400, { error: 'Unknown change' });
          }
          set(body.look, body.approved);
          save();
          return send(res, 200, snapshot());
        }
        if (url.pathname === '/api/approve-all') {
          for (const look of known.keys()) set(look, true);
          save();
          return send(res, 200, snapshot());
        }
        if (url.pathname === '/api/reject') {
          end('rejected');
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
        approvedCount: () => approvedLooks().length,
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
