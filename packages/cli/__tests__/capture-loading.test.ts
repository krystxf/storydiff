/* oxlint-disable typescript/no-unsafe-type-assertion */
// How long capture.ts waits for a story that is still loading, and for which requests it does not.
//
//   pnpm --filter storydiff-cli test
//   (needs Chromium: cd packages/cli && pnpm exec playwright install chromium)

import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';

import { PNG } from 'pngjs';

import type { ManifestEntry } from '../src/report.ts';
import { buildStorybook, corner, manifestOf, root, tempDir } from './helpers.ts';

const tmp = tempDir('storydiff-capture-loading-');

describe('a story that takes long to load', () => {
  const dir = path.join(tmp, 'loading');
  const GREEN = [0, 255, 0];
  const RED = [255, 0, 0];
  const box = { title: 'Slow', width: 100, height: 20, color: '#ff0000' };
  /** Answers /<n> after n milliseconds with a green pixel; /never not at all, and /events with a stream. */
  const server = http.createServer((request, response) => {
    const wait = Number(request.url!.slice(1));
    response.setHeader('access-control-allow-origin', '*');
    if (request.url === '/events') response.writeHead(200, { 'content-type': 'text/event-stream' }).write('data: 1\n\n');
    else if (wait) setTimeout(() => response.setHeader('content-type', 'image/png').end(PIXEL), wait);
  });
  const png = new PNG({ width: 1, height: 1 });
  png.data.set([0, 255, 0, 255]);
  const PIXEL = PNG.sync.write(png);
  const shots = path.join(dir, 'shots');
  let output = '';
  const entry = (id: string): ManifestEntry => manifestOf(shots).find((m) => m.id === id)!;
  const color = (id: string): number[] => corner(path.join(shots, entry(id).file!));

  before(async () => {
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const at = (name: string | number): string => `http://127.0.0.1:${(server.address() as AddressInfo).port}/${name}`;
    buildStorybook(dir, [
      { ...box, id: 'slow--fetch', name: 'Fetch', loads: [at(8000)] },
      { ...box, id: 'slow--chain', name: 'Chain', loads: [at(3000), at(3001), at(3002)] },
      { ...box, id: 'slow--polling', name: 'Polling', loads: [at(7000)], polls: true },
      { ...box, id: 'slow--image', name: 'Image', image: at(7001), polls: true },
      { ...box, id: 'slow--never', name: 'Never', loads: [at('never')] },
      { ...box, id: 'slow--image-never', name: 'Image Never', image: at('never') },
      // Not shown, so that only the snapshot asks for them: the one that never comes first, in a stylesheet with another.
      {
        ...box,
        id: 'slow--unseen',
        name: 'Unseen',
        child: `display:none;background:url(${at(1)})`,
        after: `background:url(${at('never')})}.other{background:url(${at(2)})`,
      },
      { ...box, id: 'live--polling', name: 'Live', polls: true },
      { ...box, id: 'live--events', name: 'Events', events: at('events') },
      { ...box, id: 'slow--play', name: 'Play', plays: 90_000 },
      // Its play function ends after the first wait for it, and before what it loads.
      { ...box, id: 'slow--long-play', name: 'Long Play', plays: 16_000, loads: [at(17_000)] },
    ]);
    const args = ['--static', path.join(dir, 'storybook-static'), '--out', shots, '--no-a11y', '--concurrency', '11'];
    // Not with spawnSync: the server runs here.
    const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', path.join(root, 'src', 'capture.ts'), ...args], {
      timeout: 120_000,
    });
    for (const stream of [child.stdout, child.stderr]) stream.on('data', (chunk: Buffer) => (output += chunk.toString()));
    assert.equal(await new Promise((resolve) => child.on('close', resolve)), 0, output);
  });
  after(() => {
    server.closeAllConnections();
    server.close();
  });

  it('is captured when it has loaded, also when it polls at the same time', () => {
    for (const id of ['slow--fetch', 'slow--chain', 'slow--polling', 'slow--image', 'slow--long-play']) {
      assert.deepEqual(color(id), GREEN, id);
      assert.equal(entry(id).unsettled, undefined, id);
    }
  });

  it('is captured as it is after a while, with a warning that names it', () => {
    assert.deepEqual(color('slow--never'), RED);
    for (const id of ['slow--never', 'slow--image-never']) {
      assert.ok(entry(id).file, id);
      assert.match(entry(id).unsettled ?? '', /^captured while it was still loading: http.*\/never$/, id);
      assert.match(output, new RegExp(`! ${id} \\[light\\]: captured while it was still loading`));
      assert.ok(entry(id).snapshot, id);
    }
  });

  it('is captured as it is when Storybook never says that it rendered, with a warning', () => {
    assert.ok(entry('slow--play').file);
    assert.equal(entry('slow--play').unsettled, 'captured while it was still loading: the story itself, or its play function');
  });

  it('is not one whose snapshot asks for a file that never comes: the snapshot goes without that one, with a warning', () => {
    assert.deepEqual(color('slow--unseen'), RED);
    assert.equal(entry('slow--unseen').unsettled, undefined);
    assert.deepEqual(
      fs
        .readFileSync(path.join(shots, entry('slow--unseen').snapshot!), 'utf8')
        .match(/http:[^)"\\]*/g)
        ?.map((url) => path.basename(url)),
      ['never'],
    );
    assert.match(output, /! slow--unseen \[light\]: snapshot without what did not load in 10 seconds: \S*\/never$/m);
  });

  it('is not one that only polls, or listens to events', () => {
    for (const id of ['live--polling', 'live--events']) {
      assert.deepEqual(color(id), RED, id);
      assert.equal(entry(id).unsettled, undefined, id);
    }
  });
});
