// scripts/test.mjs, which runs the `test` script of every package.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';

import { root, tempDir } from './helpers.ts';

const tmp = tempDir('storydiff-run-tests-');
const PASSES = "import { it } from 'node:test'; it('passes', () => {});";
const FAILS = "import { it } from 'node:test'; it('fails', () => { throw new Error('no'); });";

/** Run the script in a package with these files in __tests__. */
function runTests(name: string, files: Record<string, string>, args: string[] = []) {
  const dir = path.join(tmp, name);
  for (const [file, source] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, '__tests__', file)), { recursive: true });
    fs.writeFileSync(path.join(dir, '__tests__', file), source);
  }
  fs.mkdirSync(dir, { recursive: true });
  // NODE_TEST_CONTEXT: set in this process, it would make the inner run report to this one.
  const { NODE_TEST_CONTEXT: _, ...env } = process.env;
  const script = path.join(root, '..', '..', 'scripts', 'test.mjs');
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

  it('skips the folders with a script of their own', () => {
    const files = { 'a.test.ts': PASSES, 'native/b.test.ts': FAILS, 'react/c.test.ts': FAILS };
    const r = runTests('skipped', files, ['--skip=native', '--skip=react']);
    assert.equal(r.status, 0, r.output);
    assert.match(r.output, /# pass 1\n/);
  });
});
