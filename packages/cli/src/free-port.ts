import crypto from 'node:crypto';
import net from 'node:net';

import * as Effect from 'effect/Effect';

/**
 * A free port, for a server that starts a while after this. Below the ports that systems give to
 * outgoing connections, which would take it in between.
 */
export const freePort: Effect.Effect<number> = Effect.callback<number, NodeJS.ErrnoException>((resume) => {
  const port = crypto.randomInt(20_000, 32_000);
  const server = net.createServer().once('error', (e) => resume(Effect.fail(e)));
  server.listen(port, '127.0.0.1', () => server.close(() => resume(Effect.succeed(port))));
}).pipe(
  // EACCES: a port that Windows keeps for itself.
  Effect.retry({ while: ({ code }) => code === 'EADDRINUSE' || code === 'EACCES' }),
  Effect.orDie,
);
