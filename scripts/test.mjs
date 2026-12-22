// The `test` script of the packages: runs every *.test.ts under __tests__ of the package it is
// called in, subfolders included, with Node's test runner. It fails when there is none: `node
// --test` with a glob that matches no file runs 0 tests and passes.
//
//   node ../../scripts/test.mjs [--skip=<folder in __tests__>]... [options of node --test]
//
// --skip is for tests with a script of their own, such as test:native, which boots a simulator.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const SKIP = '--skip=';
const args = process.argv.slice(2);
const skipped = new Set(args.filter((a) => a.startsWith(SKIP)).map((a) => a.slice(SKIP.length)));

// Two patterns, because `**` alone steps over the folders whose name starts with a dot.
const files = fs
  .globSync(['__tests__/**/{,.}*.test.ts', '__tests__/**/.*/**/{,.}*.test.ts'], {
    exclude: ['**/node_modules', '**/.*/**/node_modules', ...[...skipped].map((folder) => `__tests__/${folder}`)],
    withFileTypes: true,
  })
  .filter((entry) => !entry.isDirectory())
  .map((entry) => path.join(entry.parentPath, entry.name))
  .toSorted();
if (!files.length) {
  console.error(`No *.test.ts files in ${path.resolve('__tests__')}: nothing was tested.`);
  process.exit(1);
}
const options = args.filter((a) => !a.startsWith(SKIP));
const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', '--test', ...options, ...files], {
  stdio: 'inherit',
});
// A signal sent to this script alone would otherwise leave the tests running. The runner always gets
// SIGTERM: on the others it would not stop its tests.
let stopped;
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
  process.on(signal, () => {
    stopped = signal;
    child.kill('SIGTERM');
  });
}
child.on('exit', (code) => process.exit(stopped ? 128 + os.constants.signals[stopped] : (code ?? 1)));
