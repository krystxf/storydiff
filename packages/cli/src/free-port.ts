import crypto from 'node:crypto';
import net from 'node:net';

import * as Effect from 'effect/Effect';

const listen = (port: number): Effect.Effect<net.Server, NodeJS.ErrnoException> =>
  Effect.callback((resume) => {
    const server = net.createServer((socket) => socket.destroy()).once('error', (e) => resume(Effect.fail(e)));
    server.listen(port, '127.0.0.1', () => resume(Effect.succeed(server)));
  });

/** The port that a server listens on. */
export const portOf = (server: net.Server): number => {
  const address = server.address();
  if (address === null || typeof address === 'string') throw new Error('The server listens on no port');
  return address.port;
};

const PORTS = 6000;
let next = crypto.randomInt(PORTS);
/**
 * A free port, for a server that starts a while after this. Below the ports that systems give to
 * outgoing connections, which would take it in between. Another run could take it too, so this process
 * listens on the port 6000 above it until it ends: a run that finds that one taken tries the next.
 */
export const freePort: Effect.Effect<number> = Effect.gen(function* () {
  const port = 20_000 + (next++ % PORTS);
  // First, as a look at a port that another run chose could take it just when its server starts.
  (yield* listen(port + PORTS)).unref();
  const server = yield* listen(port);
  yield* Effect.promise(() => new Promise((resolve) => server.close(resolve)));
  return port;
}).pipe(
  // EACCES: a port that Windows keeps for itself.
  Effect.retry({ while: ({ code }) => code === 'EADDRINUSE' || code === 'EACCES' }),
  Effect.orDie,
);
