// The folders storydiff empties: only ever its own, whatever --out names.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { before, describe, it } from 'node:test';
import { checkFolder, removeFolder, resetFolder } from '../src/work-folder.ts';
import { fixtureRepo, script, tempDir } from './helpers.ts';

const tmp = tempDir('storydiff-work-folder-');
/** A folder with these files in it (each with its own name as the content). */
function folder(name: string, files: string[]): string {
  const dir = path.join(tmp, name);
  fs.mkdirSync(dir, { recursive: true });
  for (const file of files) fs.writeFileSync(path.join(dir, file), file);
  return dir;
}

describe('a folder of --out', () => {
  it('is made, and emptied again on the next run', () => {
    const dir = path.join(tmp, 'new', 'head');
    resetFolder(dir);
    fs.writeFileSync(path.join(dir, 'anything.txt'), '');
    resetFolder(dir);
    assert.ok(!fs.existsSync(path.join(dir, 'anything.txt')));
    removeFolder(dir);
    assert.ok(!fs.existsSync(dir));
    removeFolder(dir); // nothing there is fine
  });

  it('is never emptied when it has files that storydiff did not write', () => {
    for (const files of [['index.html', '404.html'], ['manifest.json'], ['button--primary__light.png', 'notes.md']]) {
      const dir = folder(`foreign-${files[0]}`, files);
      for (const change of [checkFolder, removeFolder, resetFolder]) {
        assert.throws(() => change(dir), /has files that storydiff did not write \(.*Pass another --out folder/);
      }
      assert.deepEqual(fs.readdirSync(dir).sort(), files.toSorted());
    }
  });

  it('is recognised without a marker when an older version wrote it', () => {
    for (const files of [
      ['button--primary__light.png', 'button--primary__light.snapshot.json', 'manifest.json', 'cache.json'],
      ['button--primary__dark.before.png', 'button--primary__dark.after.snapshot.json', 'report.json', 'storydiff-report.html'],
      ['card--default__light.png'], // a capture that was interrupted
    ]) {
      const dir = folder(`old-${files[0]}`, files);
      resetFolder(dir);
      assert.ok(!fs.existsSync(path.join(dir, files[0])));
    }
  });

  it('cannot be a file', () => {
    folder('files', ['out']);
    assert.throws(() => checkFolder(path.join(tmp, 'files', 'out')), /out is a file, and storydiff needs a folder there/);
  });
});

describe('storydiff --out .', () => {
  const repo = path.join(tmp, 'repo');
  before(() => fixtureRepo(repo, repo));

  for (const name of ['out', 'head']) {
    it(`stops before the build, and keeps the project's own ${name}/`, () => {
      const file = path.join(repo, name, 'site.html');
      fs.mkdirSync(path.dirname(file));
      fs.writeFileSync(file, 'mine');
      const r = script('cli.ts', ['HEAD', '--build-command', 'node build.ts', '--no-open', '--out', '.'], repo);
      assert.equal(r.status, 1, r.stdout);
      assert.match(r.stderr, new RegExp(`${name} has files that storydiff did not write \\(site\\.html\\)`));
      assert.doesNotMatch(r.stdout, /Building Storybook/);
      assert.equal(fs.readFileSync(file, 'utf8'), 'mine');
      fs.rmSync(path.dirname(file), { recursive: true });
    });
  }
});
