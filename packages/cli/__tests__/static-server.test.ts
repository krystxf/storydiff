// The server that gives the capture a built Storybook: which files it serves, and which it never does.

import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { describe, it } from 'node:test';

import * as Effect from 'effect/Effect';

import { serveStatic } from '../src/capture/static-server.ts';
import { runEffect, tempDir } from './helpers.ts';

const tmp = tempDir('storydiff-static-server-');

describe('static server', () => {
  const get = (port: number, route: string): Promise<{ status: number; body: string }> =>
    new Promise((resolve, reject) => {
      // The path is sent as it is: a browser would resolve the dot segments first.
      http
        .get({ host: '127.0.0.1', port, path: route }, (res) => {
          let body = '';
          res.on('data', (c: Buffer) => (body += c));
          res.on('end', () => resolve({ status: res.statusCode ?? 0, body }));
        })
        .on('error', reject);
    });

  it('serves the build and nothing next to it or behind a symlink', async () => {
    const dir = path.join(tmp, 'static-server');
    const build = path.join(dir, 'storybook-static');
    fs.mkdirSync(path.join(build, 'sub'), { recursive: true });
    fs.mkdirSync(path.join(dir, 'storybook-static-old'));
    fs.mkdirSync(path.join(dir, 'outside'));
    fs.writeFileSync(path.join(build, 'index.html'), 'index');
    fs.writeFileSync(path.join(build, 'sub', 'ok.txt'), 'ok');
    fs.writeFileSync(path.join(build, 'app.wasm'), '');
    fs.writeFileSync(path.join(dir, 'storybook-static-old', 'secret.txt'), 'old secret');
    fs.writeFileSync(path.join(dir, 'outside', 'secret.txt'), 'outside secret');
    fs.symlinkSync(path.join(dir, 'outside'), path.join(build, 'link'), 'junction');
    const requests = async (port: number): Promise<void> => {
      assert.deepEqual(await get(port, '/'), { status: 200, body: 'index' });
      assert.deepEqual(await get(port, '/sub/ok.txt'), { status: 200, body: 'ok' });
      assert.equal((await get(port, '/sub/../sub/ok.txt')).status, 200);
      // Of any other type, WebAssembly.instantiateStreaming() refuses it.
      const wasm = await fetch(`http://127.0.0.1:${port}/app.wasm`);
      assert.equal(wasm.headers.get('content-type'), 'application/wasm');
      for (const route of [
        '/../storybook-static-old/secret.txt',
        '/..%2fstorybook-static-old%2fsecret.txt',
        '/link/secret.txt',
        '/../outside/secret.txt',
      ]) {
        const r = await get(port, route);
        assert.equal(r.status, 403, route);
        assert.doesNotMatch(r.body, /secret/, route);
      }
      assert.equal((await get(port, '/missing.txt')).status, 404);
    };
    await runEffect(Effect.flatMap(serveStatic(build), (port) => Effect.promise(() => requests(port))));
  });

  it('closes the file of a request that a page stops, and goes on after a file it cannot read', { timeout: 10_000 }, async (t) => {
    const build = path.join(tmp, 'static-server-files');
    fs.mkdirSync(build);
    fs.writeFileSync(path.join(build, 'large.bin'), Buffer.alloc(20_000_000));
    fs.writeFileSync(path.join(build, 'locked.txt'), 'locked');
    fs.writeFileSync(path.join(build, 'ok.txt'), 'ok');
    fs.chmodSync(path.join(build, 'locked.txt'), 0);
    const open = t.mock.method(fs, 'createReadStream');
    const requests = async (port: number): Promise<void> => {
      await new Promise<void>((resolve) => {
        http.get({ host: '127.0.0.1', port, path: '/large.bin' }, (res) => res.destroy()).once('close', resolve);
      });
      const file = open.mock.calls[0]!.result!;
      if (!file.closed) await new Promise<void>((resolve) => void file.once('close', resolve));
      assert.equal((await get(port, '/locked.txt')).status, 500);
      assert.deepEqual(await get(port, '/ok.txt'), { status: 200, body: 'ok' });
    };
    await runEffect(Effect.flatMap(serveStatic(build), (port) => Effect.promise(() => requests(port))));
  });
});
