/* oxlint-disable typescript/no-unsafe-type-assertion */
// Serves the built Storybook that a capture opens.

import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { pipeline } from 'node:stream';

import * as Effect from 'effect/Effect';

import { attempt, Failure } from '../runtime.ts';

const MIME: Record<string, string> = {
  '.html': 'text/html',
  '.js': 'text/javascript',
  '.mjs': 'text/javascript',
  '.css': 'text/css',
  '.json': 'application/json',
  '.map': 'application/json',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.webp': 'image/webp',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.txt': 'text/plain',
};

/**
 * Serve a built Storybook on 127.0.0.1, at the root (its files use absolute URLs too), until the scope
 * closes. Gives the port, a free one.
 */
export const serveStatic = Effect.fnUntraced(function* (root: string) {
  // The real path, so that a symlink inside the build cannot lead out of it.
  const resolvedRoot = yield* attempt(() => fs.realpathSync(path.resolve(root)));
  // root + separator: a bare prefix would also let in a sibling such as storybook-static-old.
  const inside = (f: string): boolean =>
    f === resolvedRoot || f.startsWith(resolvedRoot.endsWith(path.sep) ? resolvedRoot : resolvedRoot + path.sep);
  const server = http.createServer((req, res) => {
    try {
      const [pathname = ''] = (req.url ?? '/').split('?');
      let p = decodeURIComponent(pathname);
      if (p === '/' || p === '') p = '/index.html';
      const file = path.join(resolvedRoot, p);
      const real = fs.existsSync(file) ? fs.realpathSync(file) : file;
      if (!inside(file) || !inside(real)) {
        res.writeHead(403);
        res.end();
        return;
      }
      if (!fs.existsSync(file) || fs.statSync(file).isDirectory()) {
        res.writeHead(404);
        res.end('not found');
        return;
      }
      fs.accessSync(file, fs.constants.R_OK);
      res.writeHead(200, { 'content-type': MIME[path.extname(file)] || 'application/octet-stream' });
      // Not pipe(), which leaves the file open when the page stops the request, and throws what goes wrong with it.
      pipeline(fs.createReadStream(file), res, () => {});
    } catch (e) {
      res.writeHead(500);
      res.end(String(e));
    }
  });
  yield* Effect.acquireRelease(
    Effect.callback<void, Failure>((resume) => {
      server.once('error', (cause) => resume(Effect.fail(new Failure({ message: cause.message, cause }))));
      server.listen(0, '127.0.0.1', () => resume(Effect.void));
    }),
    () =>
      Effect.sync(() => {
        server.close();
        server.closeAllConnections();
      }),
  );
  return (server.address() as AddressInfo).port;
});
