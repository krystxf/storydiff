import assert from 'node:assert/strict';
import { once } from 'node:events';
import net from 'node:net';
import { it } from 'node:test';

import { freePort } from '../src/free-port.ts';
import { runEffect } from './helpers.ts';

it('gives another free port each time, and none that is taken', async () => {
  const first = await runEffect(freePort);
  assert.ok((first - process.pid) % 500 === 0, 'follows from the pid');
  const taken = net.createServer().listen(first + 1, '127.0.0.1');
  await once(taken, 'listening');
  const second = await runEffect(freePort);
  taken.close();
  assert.ok(second !== first && second !== first + 1, `${first}, ${second}`);
});
