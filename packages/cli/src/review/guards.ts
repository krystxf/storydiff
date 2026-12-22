// What the review's servers refuse, where Hono has no middleware for it.

import type { HttpBindings } from '@hono/node-server';
import type { MiddlewareHandler } from 'hono';

/**
 * Answers only requests that name this computer. A website can point a domain of its own at 127.0.0.1
 * (DNS rebinding) and read the answers as its own origin: its requests still carry that domain.
 */
export const localHostOnly: MiddlewareHandler<{ Bindings: HttpBindings }> = async (c, next) => {
  const { localPort } = c.env.incoming.socket;
  const host = c.req.header('host');
  if (host !== `127.0.0.1:${localPort}` && host !== `localhost:${localPort}`) return c.text('Forbidden', 403);
  return next();
};
