// The server of a built Storybook on its own, without a browser: which files it gives out, to whom, and
// how. The stories live in the report are review-server.test.ts.
//
//   npm test

import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';

import { startStatic, type StaticServer } from '../src/review/static.ts';
import { listeningOn, tempDir } from './helpers.ts';

const tmp = tempDir('storydiff-review-static-');

describe('a built Storybook served live', () => {
  const build = path.join(tmp, 'build');
  let server: StaticServer;
  let addresses: string[];

  before(async () => {
    fs.mkdirSync(path.join(build, 'assets'), { recursive: true });
    fs.mkdirSync(path.join(tmp, 'outside'));
    fs.mkdirSync(path.join(tmp, 'build-next')); // beside the build, and its name starts the same
    fs.writeFileSync(path.join(build, 'index.html'), '<!doctype html>');
    fs.writeFileSync(path.join(build, 'iframe.html'), '<!doctype html><head><title>x</title></head>');
    fs.writeFileSync(path.join(build, 'assets', 'app.js'), 'export {};');
    fs.writeFileSync(path.join(build, 'assets', '@scope a.js'), 'scoped');
    fs.writeFileSync(path.join(build, 'assets', '100%.txt'), 'percent');
    fs.writeFileSync(path.join(build, 'clip.mp4'), '0123456789');
    fs.writeFileSync(path.join(tmp, 'secret.txt'), 'secret');
    fs.writeFileSync(path.join(tmp, 'outside', 'key.txt'), 'secret');
    fs.writeFileSync(path.join(tmp, 'build-next', 'key.txt'), 'secret');
    fs.symlinkSync(path.join(tmp, 'secret.txt'), path.join(build, 'leak.txt'));
    fs.symlinkSync('../secret.txt', path.join(build, 'relative.txt'));
    fs.symlinkSync(path.join(tmp, 'outside'), path.join(build, 'linked'));
    fs.symlinkSync(path.join(build, 'assets', 'app.js'), path.join(build, 'inside.js')); // a link within the build is fine
    fs.symlinkSync(path.join(tmp, 'missing'), path.join(build, 'dangling.txt'));
    addresses = await listeningOn(async () => (server = await startStatic(build)));
  });
  after(() => server.close());

  type Answer = { status: number; headers: http.IncomingHttpHeaders; body: string };
  /** The path is sent as it is written: fetch() would resolve its `..` first, and set the Host itself. */
  const get = (route: string, headers: Record<string, string> = {}, method = 'GET'): Promise<Answer> =>
    new Promise((resolve, reject) => {
      http
        .request({ host: '127.0.0.1', port: server.port, path: route, headers, method }, (res) => {
          let body = '';
          res.setEncoding('utf8');
          res.on('data', (chunk: string) => (body += chunk));
          res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body }));
          res.on('error', reject); // cut off in the middle of the answer
        })
        .on('error', reject)
        .end();
    });
  const brief = async (route: string): Promise<[number, string]> => {
    const { status, body } = await get(route);
    return [status, body];
  };

  it('serves the files of the build, by their names decoded once', async () => {
    assert.deepEqual(await brief('/'), [200, '<!doctype html>']);
    assert.deepEqual(await brief('/assets/app.js?v=1'), [200, 'export {};']);
    assert.deepEqual(await brief('/inside.js'), [200, 'export {};']);
    assert.deepEqual(await brief('/assets/%40scope%20a.js'), [200, 'scoped']);
    assert.deepEqual(await brief('/assets/100%25.txt'), [200, 'percent']);
    for (const missing of ['/nope.txt', '/dangling.txt', '/assets', '/assets/', '/%00', '/%zz', '/assets/%2540scope%20a.js'])
      assert.deepEqual(await brief(missing), [404, 'Not found'], missing);
  });

  it('refuses a file it cannot read before it starts to answer', async (t) => {
    if (typeof process.getuid !== 'function' || process.getuid() === 0) return t.skip('Windows and root read every file');
    const locked = path.join(build, 'locked.js');
    fs.writeFileSync(locked, 'x', { mode: 0o000 });
    assert.deepEqual(await brief('/locked.js'), [404, 'Not found']);
  });

  it('serves no file outside the build, by a link neither', async () => {
    for (const route of ['/leak.txt', '/relative.txt', '/linked/key.txt']) assert.deepEqual(await brief(route), [403, 'Forbidden'], route);
    // The same answer whether or not the file is there.
    for (const route of ['/..%2fsecret.txt', '/..%2fnope.txt', '/..%2fbuild-next%2fkey.txt', '/assets/..%2f..%2fsecret.txt'])
      assert.deepEqual(await brief(route), [403, 'Forbidden'], route);
    for (const route of ['/../secret.txt', '/%2e%2e/secret.txt', '/assets/../../secret.txt']) {
      const { status, body } = await get(route);
      assert.ok([400, 403, 404].includes(status), `${route} -> ${status}`);
      assert.doesNotMatch(body, /secret/);
    }
  });

  it('answers only requests addressed to this computer', async () => {
    assert.equal((await get('/index.html', { host: `localhost:${server.port}` })).status, 200);
    for (const host of ['evil.example', `evil.example:${server.port}`, '127.0.0.1', '127.0.0.1:1'])
      assert.equal((await get('/index.html', { host })).status, 403, host);
  });

  it('cannot be reached from another computer', () => {
    assert.deepEqual(addresses, ['127.0.0.1']);
  });

  it('reads only', async () => {
    const refused = await get('/index.html', {}, 'POST');
    assert.equal(refused.status, 405);
    assert.equal(refused.headers.allow, 'GET, HEAD');
    const head = await get('/clip.mp4', {}, 'HEAD');
    assert.deepEqual([head.status, head.headers['content-length'], head.body], [200, '10', '']);
  });

  it('sends a part of a file, so that a video can seek, and never a type to guess', async () => {
    const part = await get('/clip.mp4', { range: 'bytes=2-4' });
    assert.deepEqual([part.status, part.headers['content-range'], part.body], [206, 'bytes 2-4/10', '234']);
    for (const route of ['/clip.mp4', '/iframe.html', '/nope.txt'])
      assert.equal((await get(route)).headers['x-content-type-options'], 'nosniff', route);
  });

  it('lets the browser keep nothing: a later review can get the same port', async () => {
    for (const route of ['/clip.mp4', '/iframe.html', '/nope.txt'])
      assert.equal((await get(route)).headers['cache-control'], 'no-store', route);
  });

  it('puts the live style and keyboard script into the page a story runs in', async () => {
    const page = await get('/iframe.html?id=x');
    assert.match(
      page.body,
      /^<!doctype html><head><title>x<\/title><style id="storydiff-live">.*<\/style><script id="storydiff-live-keyboard">[^]*<\/script><\/head>$/,
    );
    for (const route of ['//iframe.html', '/iframe%2ehtml', '/assets/..%2fiframe.html'])
      assert.equal((await get(route)).body, page.body, route);
  });
});
