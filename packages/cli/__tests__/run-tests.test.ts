/* oxlint-disable typescript/no-unsafe-assignment */
// scripts/test.mjs, which runs the `test` script of every package.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';

import { root, tempDir } from './helpers.ts';

const tmp = tempDir('storydiff-run-tests-');
const PASSES = "import { it } from 'node:test'; it('passes', () => {});";
const FAILS = "import { it } from 'node:test'; it('fails', () => { throw new Error('no'); });";

const script = path.join(root, '..', '..', 'scripts', 'test.mjs');
// NODE_TEST_CONTEXT: set in this process, it would make the inner run report to this one.
const { NODE_TEST_CONTEXT: _, ...env } = process.env;

/** A package with these files in __tests__. */
function testPackage(name: string, files: Record<string, string>) {
  const dir = path.join(tmp, name);
  for (const [file, source] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, '__tests__', file)), { recursive: true });
    fs.writeFileSync(path.join(dir, '__tests__', file), source);
  }
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

/** Run the script in such a package. */
function runTests(name: string, files: Record<string, string>, args: string[] = []) {
  const dir = testPackage(name, files);
  const r = spawnSync(process.execPath, [script, ...args, '--test-reporter=tap'], { cwd: dir, encoding: 'utf8', env });
  return { status: r.status, output: r.stdout + r.stderr };
}

describe('the test script of the packages', () => {
  it('fails when there is no test to run', () => {
    const packages: Record<string, Record<string, string>> = {
      none: {},
      'no-test': { 'helpers.ts': '' },
      installed: { 'node_modules/a.test.ts': PASSES },
    };
    for (const [name, files] of Object.entries(packages)) {
      const r = runTests(name, files);
      assert.equal(r.status, 1, r.output);
      assert.match(r.output, /No \*\.test\.ts files in .*__tests__/);
    }
  });

  it('runs the tests in subfolders too, and fails when one does', () => {
    const r = runTests('nested', { 'a.test.ts': PASSES, 'sub/deeper/b.test.ts': FAILS });
    assert.equal(r.status, 1, r.output);
    assert.match(r.output, /# pass 1\n# fail 1\n/);
    assert.equal(runTests('passing', { 'a.test.ts': PASSES, 'sub/b.test.ts': PASSES }).status, 0);
  });

  it('runs hidden tests too, but nothing in their node_modules', () => {
    const r = runTests('hidden', {
      '.file.test.ts': PASSES,
      '.dot/x.test.ts': PASSES,
      '.dot/.y.test.ts': PASSES,
      '.dot/node_modules/dep.test.ts': FAILS,
      // A folder named like a test is searched, not run.
      'folder.test.ts/inner.test.ts': PASSES,
    });
    assert.equal(r.status, 0, r.output);
    assert.match(r.output, /# pass 4\n/);
  });

  it('skips the folders with a script of their own', () => {
    const files = { 'a.test.ts': PASSES, 'native/b.test.ts': FAILS, 'react/c.test.ts': FAILS };
    const r = runTests('skipped', files, ['--skip=native', '--skip=react']);
    assert.equal(r.status, 0, r.output);
    assert.match(r.output, /# pass 1\n/);
  });

  for (const [signal, status] of [
    ['SIGINT', 130],
    ['SIGTERM', 143],
    ['SIGHUP', 129],
  ] as const) {
    it(`takes the tests down with it on ${signal}`, async () => {
      const pids = path.join(tmp, `pids-${signal}`);
      const slow = `import fs from 'node:fs'; import { it } from 'node:test';
      it('waits', () => {
        fs.writeFileSync(${JSON.stringify(pids)}, JSON.stringify([process.ppid, process.pid]));
        return new Promise((resolve) => setTimeout(resolve, 30_000));
      });`;
      const dir = testPackage(`stopped-by-${signal}`, { 'slow.test.ts': slow });
      const child = spawn(process.execPath, [script], { cwd: dir, env, stdio: 'ignore' });
      const exited = once(child, 'exit');
      const alive = (pid: number) => {
        try {
          return process.kill(pid, 0);
        } catch {
          return false;
        }
      };
      let started: number[] = [];
      try {
        while (!started.length) {
          assert.equal(child.exitCode, null);
          await sleep(50);
          if (fs.existsSync(pids) && fs.statSync(pids).size) started = JSON.parse(fs.readFileSync(pids, 'utf8'));
        }
        child.kill(signal);
        assert.deepEqual(await exited, [status, null]);
        for (let i = 0; i < 100 && started.some(alive); i++) await sleep(50);
        assert.deepEqual(started.filter(alive), []);
      } finally {
        child.kill();
        for (const pid of started.filter(alive)) process.kill(pid);
      }
    });
  }
});
