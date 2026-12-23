/* oxlint-disable typescript/no-unsafe-type-assertion */
// The base is built with the working tree's node_modules unless --base-install is given: a run must
// say when its lockfile says otherwise, and never reuse base screenshots made with other packages.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { before, describe, it } from 'node:test';

import { buildEnvironment, changedLockfiles, dependencyWarning, installedDependencies } from '../src/dependencies.ts';
import { fixtureRepo, gitIn, ok, runEffect, script, tempDir, type Result } from './helpers.ts';

const tmp = tempDir('storydiff-dependencies-');

describe('the lockfiles', () => {
  const repo = path.join(tmp, 'repo');
  const app = path.join(repo, 'apps', 'web');
  const git = gitIn(repo);
  const place = { repoRoot: repo, prefix: 'apps/web/' };
  const write = (file: string, text: string): void => {
    fs.mkdirSync(path.dirname(path.join(repo, file)), { recursive: true });
    fs.writeFileSync(path.join(repo, file), text);
  };
  const changed = (): Promise<string[]> => runEffect(changedLockfiles({ ...place, baseSha: git('rev-parse', 'main').stdout.trim() }));
  const installed = (): Promise<string> => runEffect(installedDependencies(place));

  before(() => {
    fs.mkdirSync(app, { recursive: true });
    write('.gitignore', 'node_modules\nbun.lock\n');
    write('pnpm-lock.yaml', 'v1\n');
    write('packages/other/yarn.lock', 'v1\n'); // not above the app
    git('init', '-q', '-b', 'main');
    git('add', '-A');
    git('commit', '-q', '-m', 'base');
  });

  it('are compared with the base commit, from the current folder up to the root', async () => {
    assert.deepEqual(await changed(), []);
    write('packages/other/yarn.lock', 'v2\n');
    write('bun.lock', 'ignored by git, so no commit has it\n');
    assert.deepEqual(await changed(), []);
    write('pnpm-lock.yaml', 'v2\n');
    write('apps/web/package-lock.json', '{}'); // only in the working tree
    assert.deepEqual(await changed(), ['apps/web/package-lock.json', 'pnpm-lock.yaml']);
    fs.rmSync(path.join(repo, 'pnpm-lock.yaml'));
    assert.deepEqual(await changed(), ['apps/web/package-lock.json', 'pnpm-lock.yaml']);
  });

  it('give a warning that has the command to pass', () => {
    assert.equal(dependencyWarning([], 'abc1234'), null);
    const text = dependencyWarning(['pnpm-lock.yaml'], 'abc1234') ?? '';
    assert.match(text, /^pnpm-lock\.yaml is not the same at abc1234/);
    assert.ok(text.includes('--base-install "pnpm install --frozen-lockfile"'), text);
  });

  it('name what is installed, together with what node_modules says about itself', async () => {
    const first = await installed();
    assert.equal(await installed(), first);
    write('node_modules/.package-lock.json', '{"react":"19"}');
    const second = await installed();
    assert.notEqual(second, first);
    write('package-lock.json', '{"react":"20"}');
    assert.notEqual(await installed(), second);
  });

  it('name what is installed for another package too: the base gets its node_modules as well', async () => {
    const first = await installed();
    write('packages/ui/node_modules/.yarn-state.yml', 'tokens: 1.0.0');
    const second = await installed();
    assert.notEqual(second, first);
    write('packages/ui/node_modules/.yarn-state.yml', 'tokens: 2.0.0');
    assert.notEqual(await installed(), second);
  });
});

describe('the environment of a build', () => {
  it('is NODE_ENV and STORYBOOK_*, and nothing else, without their values', () => {
    const env = { NODE_ENV: 'test', STORYBOOK_THEME: 'a', PATH: '/bin' };
    const hash = buildEnvironment(env);
    assert.match(hash, /^[0-9a-f]{16}$/);
    assert.equal(buildEnvironment({ PATH: '/usr/bin', NODE_ENV_FILE: '.env', STORYBOOK_THEME: 'a', NODE_ENV: 'test' }), hash);
    for (const other of [
      { ...env, NODE_ENV: 'production' },
      { ...env, STORYBOOK_THEME: 'b' },
      { ...env, STORYBOOK_X: '' },
    ])
      assert.notEqual(buildEnvironment(other), hash);
  });
});

describe('storydiff after a dependency was upgraded', () => {
  const repo = path.join(tmp, 'bump');
  const cli = (...args: string[]): { r: Result; json: { warnings: string[] } } => {
    const command = ['HEAD', '--build-command', 'node build.ts', '--no-open', '--themes', 'light', '--no-a11y', '--json', ...args];
    const r = ok(script('cli.ts', command, repo));
    return { r, json: JSON.parse(r.stdout) as { warnings: string[] } };
  };
  before(() => {
    fixtureRepo(repo, repo);
    fs.writeFileSync(path.join(repo, 'package-lock.json'), '{"tokens":"1.0.0"}');
    gitIn(repo)('add', '-A');
    gitIn(repo)('commit', '-q', '-m', 'lock');
  });

  it('warns, and takes the base screenshots again', () => {
    assert.deepEqual(cli().json.warnings, []);
    assert.match(cli().r.stderr, /Reusing the cached screenshots/);
    fs.writeFileSync(path.join(repo, 'package-lock.json'), '{"tokens":"2.0.0"}');
    const { r, json } = cli();
    assert.doesNotMatch(r.stderr, /Reusing the cached screenshots/);
    assert.equal(json.warnings.length, 1);
    assert.ok(json.warnings[0]?.includes('--base-install "npm ci"'), json.warnings[0]);
    assert.ok(r.stderr.includes(`! ${json.warnings[0]}`), r.stderr);
    // With dependencies of its own, the base has nothing to warn about.
    assert.deepEqual(cli('--base-install', 'echo installed').json.warnings, []);
  });
});
