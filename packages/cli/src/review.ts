/* oxlint-disable typescript/no-unsafe-type-assertion */
// Local review for `storydiff --review`: the small HTTP server that shows the report and takes the
// approvals. It listens on 127.0.0.1 only and nothing is sent anywhere; the page itself loads one
// stylesheet and font from Google Fonts (the wordmark).

import crypto from 'node:crypto';
import http from 'node:http';
import type { AddressInfo } from 'node:net';

import * as Deferred from 'effect/Deferred';
import * as Effect from 'effect/Effect';

import type { ReviewState } from './report-data.ts';
import { readApprovals, readStored, resetRejections, writeApprovals } from './review/approvals.ts';
import { decideStories, groupStories, type ReviewItem, type ReviewResult } from './review/result.ts';
import { Failure } from './runtime.ts';

type Ended = 'approved' | 'submitted';
type ReviewOptions = {
  html: string;
  items: ReviewItem[];
  token: string;
  file: string;
  port?: number;
};
export type ReviewServer = {
  url: string;
  /** Waits until everything is approved or the reviewer submits. */
  ended: Effect.Effect<Ended>;
  /** Where the review stands right now. */
  result(): ReviewResult;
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
function listenError(cause: NodeJS.ErrnoException, port: number): Failure {
  if (cause.code === 'EADDRINUSE')
    return new Failure({ message: `port ${port} is in use: pass another --port, or leave it out to take a free one.`, cause });
  if (cause.code === 'EACCES')
    return new Failure({ message: `port ${port} cannot be used without more permissions: pass another --port.`, cause });
  return new Failure({ message: cause.message, cause });
}
const listen = (server: http.Server, port: number) =>
  Effect.callback<void, Failure>((resume) => {
    server.once('error', (e) => resume(Effect.fail(listenError(e, port))));
    server.listen(port, '127.0.0.1', () => resume(Effect.void));
  });

/**
 * Whether the review server will be able to listen on `port` of 127.0.0.1: fails, saying why, when
 * it is taken. For an explicit --port, checked before the build and the screenshots, which take minutes.
 */
export const checkPort = Effect.fnUntraced(function* (port: number) {
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    return yield* new Failure({ message: `--port ${port} is not a port: pass a whole number from 1 to 65535.` });
  }
  const probe = http.createServer();
  yield* listen(probe, port);
  yield* Effect.callback<void>((resume) => void probe.close(() => resume(Effect.void)));
});

/** The review server, until the scope closes. */
export const startReview = Effect.fnUntraced(function* (opts: ReviewOptions) {
  // Decisions are stored per capture (by look), so that a later change in one theme asks about its story again.
  const known = new Map(opts.items.map((i) => [i.look, i]));
  const total = known.size;
  let saved = yield* readApprovals(opts.file);
  let rejected: Record<string, { reason: string; at: string }> = {};
  const run = crypto.randomBytes(6).toString('hex');
  yield* resetRejections(
    opts.file,
    opts.items.map((i) => i.key),
    run,
  );
  let endedWith: Ended | null = null;
  const ended = yield* Deferred.make<Ended>();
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
    Deferred.doneUnsafe(ended, Effect.succeed(how));
  }
  const result = (): ReviewResult => ({
    approved: opts.items.filter((i) => i.look in saved),
    rejected: opts.items.flatMap((item) => {
      const rejection = rejected[item.look];
      return rejection ? [{ item, reason: rejection.reason }] : [];
    }),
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
      const approval = next.saved[look];
      if (approval) approved[look] = approval;
    }
    const keys = new Set(touched.map((look) => known.get(look)!.key));
    const ours = opts.items.flatMap((item) => {
      const rejection = next.rejected[item.look];
      if (!rejection || !touched.includes(item.look)) return [];
      const { key, title, name, theme } = item;
      return [{ key, title, name, theme, reason: rejection.reason, at: rejection.at, pid: process.pid, run }];
    });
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

  yield* Effect.acquireRelease(listen(server, opts.port ?? 0), () =>
    Effect.gen(function* () {
      yield* Effect.sleep(150); // let the last event reach the open tabs, then drop them
      for (const c of clients) c.end();
      yield* Effect.callback<void>((resume) => {
        server.close(() => resume(Effect.void));
        server.closeAllConnections();
      });
    }),
  );
  port = (server.address() as AddressInfo).port;
  return { url: `http://127.0.0.1:${port}/`, ended: Deferred.await(ended), result } satisfies ReviewServer;
});
