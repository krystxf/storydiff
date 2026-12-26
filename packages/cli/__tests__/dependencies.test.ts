/* oxlint-disable typescript/no-unsafe-type-assertion */
// The base is built with the working tree's node_modules unless --base-install is given: a run must
// say when its lockfile says otherwise, and never reuse base screenshots made with other packages.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { before, describe, it } from 'node:test';

import {
  buildEnvironment,
  changedLockfiles,
  copyEnvFiles,
  dependencyWarning,
  installedDependencies,
  linkDependencies,
} from '../src/dependencies.ts';
import { BASE, fixtureRepo, gitIn, ok, run, runEffect, script, tempDir, type Result } from './helpers.ts';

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
  const changed = () => runEffect(changedLockfiles({ ...place, baseSha: git('rev-parse', 'main').stdout.trim() }));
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
    const both = [
      { file: 'apps/web/package-lock.json', isAtBase: false },
      { file: 'pnpm-lock.yaml', isAtBase: true },
    ];
    assert.deepEqual(await changed(), both);
    fs.rmSync(path.join(repo, 'pnpm-lock.yaml'));
    assert.deepEqual(await changed(), both);
  });

  it('give a warning that has the command to pass', () => {
    assert.equal(dependencyWarning([], 'abc1234'), null);
    const text = dependencyWarning([{ file: 'pnpm-lock.yaml', isAtBase: true }], 'abc1234') ?? '';
    assert.match(text, /^pnpm-lock\.yaml is not the same at abc1234/);
    assert.ok(text.includes('--base-install "pnpm install --frozen-lockfile"'), text);
  });

  it('give no command that needs a lockfile the base does not have', () => {
    const pnpm = { file: 'pnpm-lock.yaml', isAtBase: false };
    const moved = dependencyWarning([pnpm, { file: 'yarn.lock', isAtBase: true }], 'abc1234') ?? '';
    assert.match(moved, /^pnpm-lock\.yaml, yarn\.lock are not the same[^]*--base-install "yarn install/);
    assert.match(dependencyWarning([pnpm], 'abc1234') ?? '', /--base-install "<command that installs them>"/);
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

describe('the workspace packages that the base gets', { skip: process.platform === 'win32' }, () => {
  it('are named when their built entry is missing, if their package.json says which it is', async () => {
    const [repo, tree] = [path.join(tmp, 'linked'), path.join(tmp, 'linked-base')];
    const packages = { built: '{"main":"dist/index.js"}', odd: '{"main":["dist/index.js"]}', list: '["main"]', broken: '{' };
    fs.mkdirSync(path.join(repo, 'node_modules'), { recursive: true });
    for (const [name, json] of Object.entries(packages)) {
      const dir = path.join(repo, 'packages', name);
      fs.mkdirSync(path.join(dir, 'dist'), { recursive: true });
      fs.writeFileSync(path.join(dir, 'dist', 'index.js'), '');
      fs.writeFileSync(path.join(dir, 'package.json'), json);
      fs.symlinkSync(dir, path.join(repo, 'node_modules', name));
      fs.mkdirSync(path.join(tree, 'packages', name), { recursive: true });
    }
    const { workspace, unbuilt } = await runEffect(linkDependencies({ repoRoot: repo, prefix: '' }, tree));
    assert.deepEqual(workspace.toSorted(), ['packages/broken', 'packages/built', 'packages/list', 'packages/odd']);
    assert.deepEqual(unbuilt, [{ dir: 'packages/built', entry: 'dist/index.js' }]);
  });
});

describe('the environment of a build', () => {
  const repo = path.join(tmp, 'env');
  const place = { repoRoot: repo, prefix: 'apps/web/' };
  const write = (file: string, text: string): void => {
    fs.mkdirSync(path.dirname(path.join(repo, file)), { recursive: true });
    fs.writeFileSync(path.join(repo, file), text);
  };
  before(() => {
    write('.gitignore', '.env\n.env.local\n.env.staging\n.envrc\n');
    write('apps/web/index.js', '');
    gitIn(repo)('init', '-q', '-b', 'main');
  });

  it('is NODE_ENV and STORYBOOK_*, and nothing else, without their values', async () => {
    const env = { NODE_ENV: 'test', STORYBOOK_THEME: 'a', PATH: '/bin' };
    const environment = (of: NodeJS.ProcessEnv): Promise<string> => runEffect(buildEnvironment(place, of));
    const hash = await environment(env);
    assert.match(hash, /^[0-9a-f]{16}$/);
    assert.equal(await environment({ PATH: '/usr/bin', NODE_ENV_FILE: '.env', STORYBOOK_THEME: 'a', NODE_ENV: 'test' }), hash);
    for (const other of [
      { ...env, NODE_ENV: 'production' },
      { ...env, STORYBOOK_THEME: 'b' },
      { ...env, STORYBOOK_X: '' },
    ])
      assert.notEqual(await environment(other), hash);
  });

  it('is also the .env files that git ignores, from the current folder up to the root', async () => {
    const seen = new Set<string>();
    const isNew = async (): Promise<boolean> => seen.size < seen.add(await runEffect(buildEnvironment(place, {}))).size;
    assert.ok(await isNew());
    for (const [file, text] of [
      ['.env', 'A=1'],
      ['.env', 'A=2'],
      ['apps/web/.env.local', 'A=2'],
    ] as const) {
      write(file, text);
      assert.ok(await isNew(), `${file}: ${text}`);
    }
    write('packages/ui/.env', ''); // not above the app
    write('.envrc', ''); // of the shell
    write('.env.production', ''); // not ignored: a change of the user's
    write('apps/web/.env/bin/python', ''); // a virtual environment
    write('.env.staging', 'A=3');
    fs.chmodSync(path.join(repo, '.env.staging'), 0); // of another user
    assert.ok(!(await isNew()));

    const tree = path.join(tmp, 'env-tree');
    fs.mkdirSync(path.join(tree, 'apps', 'web'), { recursive: true });
    await runEffect(copyEnvFiles(place, tree));
    assert.deepEqual(fs.readdirSync(tree, { recursive: true }).toSorted(), ['.env', 'apps', 'apps/web', 'apps/web/.env.local']);
  });

  it('is not given to the base over a file of its own, or through a link in it', async () => {
    const [tree, outside] = [path.join(tmp, 'linked-tree'), path.join(tmp, 'outside')];
    for (const dir of [path.join(tree, 'apps'), outside]) fs.mkdirSync(dir, { recursive: true });
    fs.symlinkSync(outside, path.join(tree, 'apps', 'web'), 'junction');
    fs.writeFileSync(path.join(tree, '.env'), 'its own');
    await runEffect(copyEnvFiles(place, tree));
    assert.equal(fs.readFileSync(path.join(tree, '.env'), 'utf8'), 'its own');
    assert.deepEqual(fs.readdirSync(outside), []);
  });
});

describe('storydiff with a .env file that git ignores', () => {
  it('builds the base with it, and takes the base again when it changed', () => {
    const repo = path.join(tmp, 'env-repo');
    fixtureRepo(repo, repo);
    fs.appendFileSync(path.join(repo, '.gitignore'), '.env\n');
    gitIn(repo)('commit', '-q', '-am', 'ignore .env');
    const env = path.join(repo, '.env');
    const brand = (brands: unknown[]): void => fs.writeFileSync(env, JSON.stringify(brands));
    // The stories are what .env says, when it is there.
    const build = 'cat .env > stories.json 2>/dev/null || git checkout -q stories.json; node build.ts';
    const cli = (): string =>
      ok(script('cli.ts', ['HEAD', '--build-command', build, '--no-open', '--no-a11y', '--themes', 'light'], repo)).stdout;
    const REUSED = /Reusing the cached screenshots/;
    for (const story of [BASE[3], BASE[4]]) {
      brand([story]);
      const taken = cli();
      assert.match(taken, /0 changed · 0 added · 0 removed · 1 unchanged/);
      assert.doesNotMatch(taken, REUSED);
    }
    assert.match(cli(), REUSED);
    fs.rmSync(env);
    const without = cli();
    assert.match(without, /0 changed · 0 added · 0 removed · 6 unchanged/);
    assert.doesNotMatch(without, REUSED);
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

describe('storydiff after pnpm upgraded a dependency', () => {
  it('leaves what is installed alone, and builds the base with it', () => {
    const repo = path.join(tmp, 'pnpm-bump');
    // An outer pnpm, such as that of `pnpm test`, tells the ones it starts not to install.
    const env = { pnpm_config_verify_deps_before_run: undefined, npm_config_verify_deps_before_run: undefined };
    fixtureRepo(repo, repo);
    const git = gitIn(repo);
    fs.appendFileSync(path.join(repo, '.gitignore'), 'node_modules/\n');
    for (const version of ['1.0.0', '2.0.0']) {
      const tokens = path.join(repo, `tokens-${version}`);
      fs.mkdirSync(tokens);
      fs.writeFileSync(path.join(tokens, 'package.json'), JSON.stringify({ name: 'tokens', version }));
      const app = {
        scripts: { build: 'node build.ts && cat node_modules/tokens/package.json' },
        dependencies: { tokens: `file:tokens-${version}` },
      };
      fs.writeFileSync(path.join(repo, 'package.json'), JSON.stringify(app));
      ok(run('pnpm', ['install', '--offline', '--no-frozen-lockfile'], repo, env));
      git('add', '-A');
      git('commit', '-q', '-m', version);
    }
    const installed = (): string => fs.readFileSync(path.join(repo, 'node_modules/.pnpm/lock.yaml'), 'utf8');
    const before = installed();
    const args = ['HEAD^', '--build-command', 'pnpm build', '--no-open', '--themes', 'light', '--no-a11y'];
    const { stdout } = ok(script('cli.ts', args, repo, env));
    assert.equal(stdout.match(/"version":"2\.0\.0"/g)?.length, 2, stdout); // both sides
    assert.equal(installed(), before);
  });
});
