// A run's own copy of a Storybook build (src/work-folder.ts), which is captured and served: whatever happens
// to the original afterwards, the copy stays as it was, and it serves what the original served.

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';

import * as Effect from 'effect/Effect';

import { startStatic } from '../src/review/static.ts';
import { copyFolder } from '../src/work-folder.ts';
import { tempDir } from './helpers.ts';

const tmp = tempDir('storydiff-copy-folder-');

describe('the copy of a build', () => {
  it('is of its own when the static folder and files in it are links', async () => {
    const real = path.join(tmp, 'builds', 'today');
    fs.mkdirSync(path.join(real, 'assets', 'deep'), { recursive: true });
    fs.writeFileSync(path.join(real, 'assets', 'app.js'), 'first');
    fs.writeFileSync(path.join(tmp, 'secret.txt'), 'secret');
    fs.symlinkSync(path.join(real, 'assets', 'app.js'), path.join(real, 'absolute.js'));
    fs.symlinkSync('../app.js', path.join(real, 'assets', 'deep', 'relative.js'));
    fs.symlinkSync(path.join(real, 'assets'), path.join(real, 'folder'));
    fs.symlinkSync('../../secret.txt', path.join(real, 'outside.txt'));
    fs.symlinkSync('gone.txt', path.join(real, 'dangling.txt'));
    const from = path.join(tmp, 'storybook-static');
    fs.symlinkSync(real, from);
    fs.symlinkSync(path.join(from, 'assets', 'app.js'), path.join(real, 'through-the-link.js'));

    const to = path.join(tmp, 'review', 'storybook');
    Effect.runSync(copyFolder(from, to));
    fs.writeFileSync(path.join(real, 'assets', 'app.js'), 'second'); // built again

    const server = await startStatic(to);
    const get = async (route: string): Promise<[number, string]> => {
      const response = await fetch(`http://127.0.0.1:${server.port}/${route}`);
      return [response.status, await response.text()];
    };
    try {
      for (const route of ['assets/app.js', 'absolute.js', 'assets/deep/relative.js', 'folder/app.js', 'through-the-link.js'])
        assert.deepEqual(await get(route), [200, 'first'], route);
      assert.deepEqual(await get('outside.txt'), [403, 'Forbidden']);
      assert.deepEqual(await get('dangling.txt'), [404, 'Not found']);
    } finally {
      server.close();
    }
  });
});
