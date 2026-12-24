// A capture that is stopped, or whose parent is killed: it ends at once, with its browser.
//
//   pnpm --filter storydiff-cli test
//   (needs Chromium: cd packages/cli && pnpm exec playwright install chromium)

import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { before, describe, it } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';

import { buildStorybook, descendants, isRunning, root, tempDir } from './helpers.ts';

const tmp = tempDir('storydiff-capture-stopped-');

describe('a capture that is stopped', () => {
  const dir = path.join(tmp, 'stopped');
  const hasPicture = (shots: string): boolean => fs.existsSync(shots) && fs.readdirSync(shots).some((f) => f.endsWith('.png'));
  before(() => {
    const box = { title: 'Box', width: 100, height: 20, color: '#0000ff' };
    buildStorybook(
      dir,
      Array.from({ length: 60 }, (_, n) => ({ ...box, id: `box--${n}`, name: `Box ${n}` })),
    );
  });

  it('ends without an error for each story that is left', async () => {
    const shots = path.join(dir, 'shots');
    const args = [path.join(root, 'src', 'capture.ts'), '--static', path.join(dir, 'storybook-static'), '--out', shots];
    const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', ...args]);
    let output = '';
    for (const stream of [child.stdout, child.stderr]) stream.on('data', (chunk: Buffer) => (output += chunk.toString()));
    const exited = new Promise<number | null>((resolve) => child.on('close', resolve));
    while (child.exitCode === null && !hasPicture(shots)) await sleep(20);
    child.kill('SIGINT');
    assert.equal(await exited, 130, output);
    assert.equal(output, '');
    assert.ok(!fs.existsSync(path.join(shots, 'manifest.json')));
  });

  it('ends, with its browser, when the process that started it was killed', async () => {
    const shots = path.join(dir, 'shots-alone');
    const args = [path.join(root, 'src', 'capture.ts'), '--static', path.join(dir, 'storybook-static'), '--out', shots];
    // As the CLI starts it: in a process group of its own.
    const start = `require('node:child_process').spawn(process.execPath, ${JSON.stringify(args)}, { detached: true, stdio: 'ignore' })`;
    const parent = spawn(process.execPath, ['-e', start]);
    while (parent.exitCode === null && !hasPicture(shots)) await sleep(20);
    const started = descendants(parent.pid!);
    assert.ok(started.length > 1, 'no capture with a browser');
    parent.kill('SIGKILL');
    while (started.some(isRunning)) await sleep(20);
    assert.ok(!fs.existsSync(path.join(shots, 'manifest.json')), 'it went on until the last story');
  });

  it('removes the profile of a browser that is only starting', async () => {
    const dir = path.join(tmp, 'starting');
    buildStorybook(dir, [{ id: 'box--one', title: 'Box', name: 'One', width: 100, height: 20, color: '#0000ff' }]);
    const temp = path.join(dir, 'temp'); // where Playwright makes the profile, before it starts the browser
    fs.mkdirSync(temp);
    const profiles = (): string[] => fs.readdirSync(temp).filter((f) => f.startsWith('playwright_'));
    const args = ['--static', path.join(dir, 'storybook-static'), '--out', path.join(dir, 'shots')];
    const child = spawn(process.execPath, [path.join(root, 'src', 'capture.ts'), ...args], {
      env: { ...process.env, TMPDIR: temp, NODE_OPTIONS: '--disable-warning=ExperimentalWarning' },
    });
    let output = '';
    for (const stream of [child.stdout, child.stderr]) stream.on('data', (chunk: Buffer) => (output += chunk.toString()));
    const exited = new Promise<number | null>((resolve) => child.on('close', resolve));
    while (child.exitCode === null && !profiles().length) await sleep(5);
    child.kill('SIGTERM');
    assert.equal(await exited, 143, output);
    assert.equal(output, '');
    assert.deepEqual(profiles(), []);
  });
});
