/* oxlint-disable typescript/no-unsafe-type-assertion */
// What the review's servers refuse: the one of the page and its API, and those of the live stories,
// where Hono has no middleware for it.

import crypto from 'node:crypto';
import type http from 'node:http';

import type { HttpBindings } from '@hono/node-server';
import type { MiddlewareHandler } from 'hono';

/** Whether a Host header, or an origin without its scheme, is this computer's at `port`. */
export const hostOk = (host: string | undefined, port: number | undefined): boolean =>
  host === `127.0.0.1:${port}` || host === `localhost:${port}`;

/**
 * Answers only requests that name this computer. A website can point a domain of its own at 127.0.0.1
 * (DNS rebinding) and read the answers as its own origin: its requests still carry that domain.
 */
export const localHostOnly: MiddlewareHandler<{ Bindings: HttpBindings }> = async (c, next) => {
  if (!hostOk(c.req.header('host'), c.env.incoming.socket.localPort)) return c.text('Forbidden', 403);
  return next();
};

/** A request the API refuses, with the status to answer. */
export class RequestError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

const tokenOk = (given: string | string[] | undefined, token: string): boolean => {
  if (typeof given !== 'string') return false;
  const a = Buffer.from(given);
  const b = Buffer.from(token);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
};

/** Throws for a POST that the review's page does not send: from another origin, without the run's token, or not JSON. */
export function checkPost(req: http.IncomingMessage, port: number, token: string): void {
  if (req.headers.origin && !hostOk(req.headers.origin.replace(/^https?:\/\//, ''), port)) throw new RequestError(403, 'Forbidden origin');
  if (!tokenOk(req.headers['x-storydiff-token'], token)) throw new RequestError(403, 'Missing or wrong token');
  if (!String(req.headers['content-type'] ?? '').startsWith('application/json')) throw new RequestError(415, 'Send JSON');
}

const MAX_BODY = 16 * 1024;

/** The JSON body of a request: at most MAX_BODY bytes (413), and an object (400). */
export function readBody(req: http.IncomingMessage): Promise<Record<string, unknown>> {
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
