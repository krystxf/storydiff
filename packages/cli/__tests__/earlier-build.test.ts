// A build that writes nothing to --static-dir must not leave an old build there to be compared.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { before, describe, it } from 'node:test';

import { HEAD, fixtureRepo, gitIn, ok, run, script, tempDir, type Result } from './helpers.ts';

const tmp = tempDir('storydiff-earlier-build-');

describe('an earlier build in the static dir', () => {
  const repo = path.join(tmp, 'repo');
  const index = path.join(repo, 'storybook-static', 'index.json');
  const old = new Date('2026-01-02T03:04:05Z');
  const cli = (command: string): Result =>
    script('cli.ts', ['HEAD', '--build-command', command, '--no-open', '--themes', 'light', '--no-a11y'], repo);

  before(() => {
    fixtureRepo(repo, repo);
    ok(run(process.execPath, ['build.ts'], repo));
    fs.utimesSync(index, old, old);
    fs.writeFileSync(path.join(repo, 'stories.json'), JSON.stringify(HEAD));
  });

  it('is not compared when the build writes to another folder, and is left as it was', () => {
    const content = fs.readFileSync(index, 'utf8');
    for (const command of ['node build.ts elsewhere', 'echo nothing', 'exit 3']) {
      const r = cli(command);
      assert.equal(r.status, 1, r.stdout);
      if (command === 'exit 3') assert.match(r.stderr, /The Storybook build failed/);
      else
        assert.match(r.stderr, /no new index\.json\)\. The Storybook there is an earlier one \(.*2026.*--static-dir must name the folder/);
      assert.doesNotMatch(r.stdout, /Taking screenshots/);
      assert.equal(fs.readFileSync(index, 'utf8'), content);
      assert.equal(fs.statSync(index).mtimeMs, old.getTime());
    }
  });

  it('is not compared in the base checkout either, when a commit has it', () => {
    gitIn(repo)('add', '-f', 'storybook-static');
    gitIn(repo)('commit', '-q', '-m', 'commit the build');
    // Writes to the static dir in the working tree, and to another folder in the base checkout.
    fs.writeFileSync(
      path.join(repo, 'build.mjs'),
      `import { execFileSync } from 'node:child_process';
execFileSync(process.execPath, ['build.ts', process.cwd().includes('storydiff-base-') ? 'elsewhere' : 'storybook-static'], { stdio: 'inherit' });
`,
    );
    const r = cli(`node ${path.join(repo, 'build.mjs')}`);
    assert.equal(r.status, 1, r.stdout);
    assert.match(r.stdout, /Taking screenshots of your working tree/);
    assert.match(r.stderr, /left no Storybook build in .*storydiff-base-.*The Storybook there is an earlier one/);
  });
});
