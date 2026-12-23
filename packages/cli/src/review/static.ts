// The built Storybooks, each on a port of its own. Loaded only for a review: a plain run needs no server.

import fs from 'node:fs';
import path from 'node:path';

import { serve, type HttpBindings, type ServerType } from '@hono/node-server';
import { serveStatic } from '@hono/node-server/serve-static';
import * as Effect from 'effect/Effect';
import { Hono, type MiddlewareHandler } from 'hono';
import { HTTPException } from 'hono/http-exception';
import { methodNotAllowed } from 'hono/method-not-allowed';
import { tryDecodeURIComponent } from 'hono/utils/url';

import { LIVE_HEAD } from '../live-frame.ts';
import { attempt, Failure } from '../runtime.ts';
import { localHostOnly } from './guards.ts';

/**
 * The page a story runs in. The report shows a story at the size of its root, with no margin or
 * padding around it (Storybook's "padded" layout), as capture.ts screenshots it: the same here.
 */
function livePage(file: string): string {
  const html = fs.readFileSync(file, 'utf8');
  const head = html.search(/<\/head>/i);
  const at = head >= 0 ? head : (/^\s*<!doctype[^>]*>/i.exec(html)?.[0].length ?? 0); // after the doctype: no quirks mode
  return html.slice(0, at) + LIVE_HEAD + html.slice(at);
}

/**
 * The real path of a file, or undefined when there is none to read (nor for a path that cannot be one: a
 * NUL byte). Whether it can be read is asked here: serveStatic finds out only after it has sent the 200.
 */
function realFile(asked: string): string | undefined {
  try {
    const file = fs.realpathSync(asked);
    fs.accessSync(file, fs.constants.R_OK);
    return fs.statSync(file).isFile() ? file : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The file of the build at `asked`. Never one outside `root`, the build's real path: not by `..`, and
 * not by a link (a file or a folder), which can point anywhere on the disk and which serveStatic follows.
 */
function fileInside(root: string, asked: string): string {
  const isInside = (file: string): boolean => file.startsWith(root + path.sep);
  if (!isInside(asked)) throw new HTTPException(403, { message: 'Forbidden' });
  const file = realFile(asked);
  if (!file) throw new HTTPException(404, { message: 'Not found' });
  if (!isInside(file)) throw new HTTPException(403, { message: 'Forbidden' });
  return file;
}

/** Answers with a file of the build. Which file is decided here, and serveStatic only sends it. */
const buildFiles =
  (root: string): MiddlewareHandler =>
  async (c, next) => {
    c.header('x-content-type-options', 'nosniff');
    c.header('cache-control', 'no-store'); // a later review can get this port, for another build
    // Hono leaves reserved characters encoded: /%40scope.js is a file named @scope.js.
    const asked = path.join(root, c.req.path === '/' ? 'index.html' : tryDecodeURIComponent(c.req.path));
    const file = fileInside(root, asked);
    if (asked === path.join(root, 'iframe.html')) return c.html(livePage(file));
    return serveStatic({ path: file })(c, next);
  };

/**
 * Serves a built Storybook at the root of a port of its own on 127.0.0.1, as capture.ts does when it
 * takes the screenshots: a story that asks for /fonts/x.woff2 or /_next/... finds it here too. Each build
 * (head, base) gets its own port, and none is the review server's, so story code is another origin and
 * cannot read the review token or call the review API. Static files only: no directory listing, no path
 * outside the build directory, by a link neither. Gives the port, which is served until the scope closes.
 */
export const startStatic = Effect.fnUntraced(function* (dir: string) {
  const root = yield* attempt(() => fs.realpathSync(dir));
  const app = new Hono<{ Bindings: HttpBindings }>();
  app.use(localHostOnly);
  app.use(methodNotAllowed({ app }));
  app.get('*', buildFiles(root));
  const { port } = yield* Effect.acquireRelease(
    Effect.callback<{ server: ServerType; port: number }, Failure>((resume) => {
      const server = serve({ fetch: app.fetch, hostname: '127.0.0.1', port: 0 }, (at) => resume(Effect.succeed({ server, port: at.port })));
      server.once('error', (cause: Error) => resume(Effect.fail(new Failure({ message: cause.message, cause }))));
    }),
    ({ server }) =>
      Effect.sync(() => {
        server.close();
        if ('closeAllConnections' in server) server.closeAllConnections(); // an open tab would keep storydiff running
      }),
  );
  return port;
});
