/* oxlint-disable typescript/no-unsafe-type-assertion */
// Local review for `storydiff --review`: the small HTTP server that shows the report and takes the
// approvals. It listens on 127.0.0.1 only and nothing is sent anywhere; the page itself loads one
// stylesheet and font from Google Fonts (the wordmark).

import http from 'node:http';
import type { AddressInfo } from 'node:net';

import * as Effect from 'effect/Effect';

import type { ReviewState } from '../report-data.ts';
import { Failure } from '../runtime.ts';
import { checkPost, hostOk, readBody, RequestError } from './guards.ts';
import { groupStories, type ReviewItem, type ReviewResult } from './result.ts';
import { startSession, type Decision, type Ended } from './session.ts';

type ReviewOptions = {
  html: string;
  items: readonly ReviewItem[];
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

const MAX_REASON = 2000;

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

const send = (res: http.ServerResponse, status: number, body: unknown): void => {
  res.writeHead(status, { ...API_HEADERS, 'content-type': 'application/json' });
  res.end(JSON.stringify(body));
};
/** The state as the event that open pages follow. */
const stateEvent = (state: ReviewState): string => `event: state\ndata: ${JSON.stringify(state)}\n\n`;

/** The decision that a request asks for, and the looks it is on: whole stories of the review. Throws for anything else. */
function readDecision(body: Record<string, unknown>, items: readonly ReviewItem[]): { which: string[]; taken: Decision } {
  const known = new Set(items.map((i) => i.look));
  // A story is decided in all its themes at once: `looks` names its captures (`look`, when it has one).
  const { look, looks, decision, reason } = body;
  const which = looks !== undefined ? looks : [look];
  if (!Array.isArray(which) || !which.length || !which.every((l): l is string => typeof l === 'string' && known.has(l)))
    throw new RequestError(400, 'Unknown change');
  if (decision !== 'approved' && decision !== 'rejected' && decision !== null) throw new RequestError(400, 'Unknown decision');
  if (reason !== undefined && typeof reason !== 'string') throw new RequestError(400, 'The reason must be text');
  // Its other themes would stay undecided, or be approved while this one is rejected, with nobody told.
  const partial = groupStories(items).find(
    (story) => story.items.some((i) => which.includes(i.look)) && !story.items.every((i) => which.includes(i.look)),
  );
  if (partial) {
    const { title, name, themes } = partial;
    throw new RequestError(400, `Decide ${title} › ${name} in all its themes at once (${themes.join(', ')})`);
  }
  return { which, taken: decision === 'rejected' ? { reason: (reason ?? '').slice(0, MAX_REASON) } : decision };
}

/** The review server, until the scope closes. */
export const startReview = Effect.fnUntraced(function* (opts: ReviewOptions) {
  const clients = new Set<http.ServerResponse>();
  const { state, decide, approveRest, end, hasEnded, ended, result } = yield* startSession(opts.items, opts.file, (changed) => {
    const event = stateEvent(changed);
    for (const c of clients) c.write(event);
  });
  let port = 0;

  /** Take a request's decisions, and answer with the new state, or 500 with why they were not saved. */
  const saveOr500 = (res: http.ServerResponse, save: () => void): void => {
    try {
      save();
    } catch (e) {
      return send(res, 500, { error: `The decision could not be saved: ${(e as Error).message}` });
    }
    send(res, 200, state());
  };

  // Answers one request. It catches everything itself, so the server ignores the promise.
  const handleRequest = async (req: http.IncomingMessage, res: http.ServerResponse): Promise<void> => {
    try {
      // A page on another site can reach 127.0.0.1 too (and DNS can be pointed here): only our own origin is served.
      if (!hostOk(req.headers.host, port)) return send(res, 403, { error: 'Forbidden host' });
      const url = new URL(req.url ?? '/', `http://127.0.0.1:${port}`);
      const isPost = req.method === 'POST';
      if (isPost) checkPost(req, port, opts.token);
      else if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, { error: 'Method not allowed' });

      if (!isPost && url.pathname === '/') {
        // The page holds the token. The boundary is the browser: other sites, and the live stories on
        // their own origins, cannot read it. Not the computer: any local process can ask for this page,
        // as it can read your files, so another user on the machine is not kept out by the token.
        res.writeHead(200, PAGE_HEADERS);
        return void res.end(opts.html);
      }
      if (!isPost && url.pathname === '/api/state') return send(res, 200, state());
      if (!isPost && url.pathname === '/api/events') {
        res.writeHead(200, { ...API_HEADERS, 'content-type': 'text/event-stream', connection: 'keep-alive' });
        if (req.method === 'HEAD') return void res.end(); // (Node sends no body for HEAD: this one has no end)
        res.write(stateEvent(state()));
        clients.add(res);
        req.on('close', () => clients.delete(res));
        return;
      }
      if (isPost && url.pathname.startsWith('/api/')) {
        if (hasEnded()) return send(res, 409, { error: 'The review has ended' });
        const body = await readBody(req);
        if (url.pathname === '/api/decide') {
          const { which, taken } = readDecision(body, opts.items);
          return saveOr500(res, () => decide(which, taken));
        }
        if (url.pathname === '/api/submit') {
          end('submitted');
          return send(res, 200, state());
        }
        if (url.pathname === '/api/approve-all') return saveOr500(res, approveRest);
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
  return { url: `http://127.0.0.1:${port}/`, ended, result } satisfies ReviewServer;
});
