// The `test` script of the packages: runs every *.test.ts under __tests__ of the package it is
// called in, subfolders included, with Node's test runner. It fails when there is none: `node
// --test` with a glob that matches no file runs 0 tests and passes.
//
//   node ../../scripts/test.mjs [--skip=<folder in __tests__>]... [options of node --test]
//
// --skip is for tests with a script of their own, such as test:native, which boots a simulator.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const SKIP = '--skip=';
const args = process.argv.slice(2);
const skipped = new Set(args.filter((a) => a.startsWith(SKIP)).map((a) => a.slice(SKIP.length)));

/** The test files of a folder in __tests__, as paths from the package. */
const testFiles = (dir) =>
  fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const file = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      return entry.name === 'node_modules' || skipped.has(path.relative('__tests__', file)) ? [] : testFiles(file);
    }
    return entry.name.endsWith('.test.ts') ? [file] : [];
  });

const files = fs.existsSync('__tests__') ? testFiles('__tests__').toSorted() : [];
if (!files.length) {
  console.error(`No *.test.ts files in ${path.resolve('__tests__')}: nothing was tested.`);
  process.exit(1);
}
const options = args.filter((a) => !a.startsWith(SKIP));
const { status } = spawnSync(process.execPath, ['--disable-warning=ExperimentalWarning', '--test', ...options, ...files], {
  stdio: 'inherit',
});
process.exit(status ?? 1);
