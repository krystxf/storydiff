import crypto from 'node:crypto';
import net from 'node:net';

/**
 * A free port, for a server that starts a while after this. Below the ports that systems give to
 * outgoing connections, which would take it in between.
 */
export async function freePort(): Promise<number> {
  const port = crypto.randomInt(20_000, 32_000);
  const isFree = await new Promise<boolean>((resolve, reject) => {
    const srv = net.createServer().once('error', (e: NodeJS.ErrnoException) =>
      // EACCES: a port that Windows keeps for itself.
      e.code === 'EADDRINUSE' || e.code === 'EACCES' ? resolve(false) : reject(e),
    );
    srv.listen(port, '127.0.0.1', () => srv.close(() => resolve(true)));
  });
  return isFree ? port : freePort();
}
