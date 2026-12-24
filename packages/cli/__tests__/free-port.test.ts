import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { once } from 'node:events';
import net from 'node:net';
import { it } from 'node:test';
import { promisify } from 'node:util';

import { freePort } from '../src/free-port.ts';
import { runEffect } from './helpers.ts';

it('gives another free port each time, and none that is taken', async () => {
  const first = await runEffect(freePort);
  const taken = net.createServer().listen(first + 1, '127.0.0.1');
  await once(taken, 'listening').catch(() => {}); // taken by another program: as good
  const second = await runEffect(freePort);
  taken.close();
  assert.ok(second !== first && second !== first + 1, `${first}, ${second}`);
});

it('gives no port that another run got and does not listen on yet', async () => {
  const first = await runEffect(freePort);
  // Another process that starts to look at the same port.
  const { stdout } = await promisify(execFile)(process.execPath, [
    '--input-type=module',
    '--eval',
    `import crypto from 'node:crypto';
    import * as Effect from 'effect/Effect';
    crypto.randomInt = () => ${first - 20_000};
    const { freePort } = await import('${import.meta.resolve('../src/free-port.ts')}');
    console.log(await Effect.runPromise(freePort));`,
  ]);
  // The next one, or a few further when those are taken. The ports start again after 6000.
  const steps = (Number(stdout) - first + 6000) % 6000;
  assert.ok(steps > 0 && steps < 100, `${first}, ${stdout}`);
});
