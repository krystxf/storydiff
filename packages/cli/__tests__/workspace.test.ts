// The base checkout of a workspace monorepo: its node_modules link to the installed packages, but
// a workspace package must come from the base commit, not from the working tree. Hand-made
// node_modules in the npm and pnpm layouts, so nothing is installed.
//
//   npm test        (the CLI test needs Chromium: npx playwright install chromium)

import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { before, describe, it } from 'node:test';

import * as Effect from 'effect/Effect';

import { linkDependencies } from '../src/dependencies.ts';
import type { Report } from '../src/report.ts';
import { gitIn, ok, readJson, root, script, tempDir } from './helpers.ts';

const tmp = tempDir('storydiff-workspace-');

/** Write files under `dir`: a string is a file, a ['link', target] a relative symlink. */
function write(dir: string, files: Record<string, string | ['link', string]>): void {
  for (const [name, content] of Object.entries(files)) {
    const file = path.join(dir, name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    if (typeof content === 'string') fs.writeFileSync(file, content);
    else fs.symlinkSync(content[1], file);
  }
}
const pkg = (name: string, main = 'index.js'): string => JSON.stringify({ name, version: '1.0.0', main });
const color = (value: string): string => `module.exports = { color: ${JSON.stringify(value)} };\n`;
/** What `require(id)` gives from a file in `dir`, as Node resolves it. */
const load = (dir: string, id: string): unknown => createRequire(path.join(dir, 'index.js'))(id);

describe('linkDependencies', () => {
  // The sources, as both the working tree and the base commit have them (the base with other colors).
  const sources = (ui: string): Record<string, string> => ({
    'package.json': JSON.stringify({ name: 'acme', private: true, workspaces: ['apps/*', 'packages/*'] }),
    'apps/web/index.js': '',
    'packages/ui/package.json': pkg('@acme/ui'),
    'packages/ui/index.js': color(ui),
    'packages/ui/cli.js': '',
    'packages/built/package.json': pkg('@acme/built', 'dist/index.js'),
  });

  it('links a workspace package to the base checkout in the npm layout', () => {
    const repo = path.join(tmp, 'npm', 'repo');
    const tree = path.join(tmp, 'npm', 'tree');
    write(repo, {
      ...sources('head'),
      'packages/built/dist/index.js': color('built'), // built in the working tree, not committed
      'packages/new/package.json': pkg('@acme/new'), // only in the working tree
      // npm hoists everything to the root, and links the workspace packages there.
      'node_modules/left-pad/package.json': pkg('left-pad'),
      'node_modules/left-pad/index.js': color('installed'),
      'node_modules/@acme/ui': ['link', '../../packages/ui'],
      'node_modules/@acme/built': ['link', '../../packages/built'],
      'node_modules/@acme/new': ['link', '../../packages/new'],
      'node_modules/.bin/ui': ['link', '../@acme/ui/cli.js'],
      'node_modules/.package-lock.json': '{}',
    });
    write(tree, sources('base'));

    const linked = Effect.runSync(linkDependencies({ repoRoot: repo, prefix: '' }, tree));
    assert.deepEqual(linked.workspace.sort(), ['packages/built', 'packages/ui']);
    assert.deepEqual(linked.missing, ['packages/new']);
    assert.deepEqual(linked.unbuilt, [{ dir: 'packages/built', entry: 'dist/index.js' }]);

    assert.deepEqual(load(path.join(tree, 'apps', 'web'), '@acme/ui'), { color: 'base' });
    assert.deepEqual(load(path.join(tree, 'apps', 'web'), 'left-pad'), { color: 'installed' });
    assert.equal(
      fs.realpathSync(path.join(tree, 'node_modules', 'left-pad')),
      fs.realpathSync(path.join(repo, 'node_modules', 'left-pad')),
    );
    assert.equal(
      fs.realpathSync(path.join(tree, 'node_modules', '.bin', 'ui')),
      fs.realpathSync(path.join(tree, 'packages', 'ui', 'cli.js')),
    );
    assert.ok(fs.existsSync(path.join(tree, 'node_modules', '.package-lock.json')));
    assert.ok(!fs.existsSync(path.join(tree, 'node_modules', '@acme', 'new')));
    // The working tree's node_modules is not touched.
    assert.deepEqual(load(path.join(repo, 'apps', 'web'), '@acme/ui'), { color: 'head' });
  });

  it('links a workspace package to the base checkout in the pnpm layout', () => {
    const repo = path.join(tmp, 'pnpm', 'repo');
    const tree = path.join(tmp, 'pnpm', 'tree');
    const store = 'node_modules/.pnpm/left-pad@1.0.0/node_modules/left-pad';
    write(repo, {
      ...sources('head'),
      'pnpm-workspace.yaml': 'packages: [apps/*, packages/*]\n',
      'node_modules/.modules.yaml': '',
      [`${store}/package.json`]: pkg('left-pad'),
      [`${store}/index.js`]: color('installed'),
      'node_modules/left-pad': ['link', '.pnpm/left-pad@1.0.0/node_modules/left-pad'],
      // Each package's own node_modules links its dependencies: the store's, and the workspace's.
      'apps/web/node_modules/left-pad': ['link', `../../../${store}`],
      'apps/web/node_modules/@acme/ui': ['link', '../../../../packages/ui'],
      'apps/web/node_modules/.bin/ui': '#!/bin/sh\nexec node "$(dirname "$0")/../@acme/ui/cli.js" "$@"\n',
      'packages/ui/node_modules/left-pad': ['link', `../../../${store}`],
    });
    write(tree, sources('base'));

    const linked = Effect.runSync(linkDependencies({ repoRoot: repo, prefix: '' }, tree));
    assert.deepEqual(linked.workspace, ['packages/ui']);
    assert.deepEqual(load(path.join(tree, 'apps', 'web'), '@acme/ui'), { color: 'base' });
    assert.deepEqual(load(path.join(tree, 'apps', 'web'), 'left-pad'), { color: 'installed' });
    assert.deepEqual(load(path.join(tree, 'packages', 'ui'), 'left-pad'), { color: 'installed' });
    // The store is linked as it is, and a bin script is a copy that finds its package from where it is.
    assert.equal(fs.realpathSync(path.join(tree, 'node_modules', '.pnpm')), fs.realpathSync(path.join(repo, 'node_modules', '.pnpm')));
    const bin = path.join(tree, 'apps', 'web', 'node_modules', '.bin', 'ui');
    assert.ok(!fs.lstatSync(bin).isSymbolicLink());
    // Real folders that hold links: the checkout's own, which the build can write to.
    assert.ok(!fs.lstatSync(path.join(tree, 'apps', 'web', 'node_modules')).isSymbolicLink());
  });

  it('links the package at the root of the repository to the base checkout', () => {
    const repo = path.join(tmp, 'root', 'repo');
    const tree = path.join(tmp, 'root', 'tree');
    const library = (value: string) => ({ 'package.json': pkg('my-lib'), 'index.js': color(value), 'example/index.js': '' });
    write(repo, { ...library('head'), 'example/node_modules/my-lib': ['link', '../..'] }); // "my-lib": "file:.."
    write(tree, library('base'));

    const linked = Effect.runSync(linkDependencies({ repoRoot: repo, prefix: '' }, tree));
    assert.deepEqual(linked, { workspace: ['.'], missing: [], unbuilt: [] });
    assert.deepEqual(load(path.join(tree, 'example'), 'my-lib'), { color: 'base' });
  });

  it('links the node_modules of the current folder, however deep it is', () => {
    const repo = path.join(tmp, 'deep', 'repo');
    const tree = path.join(tmp, 'deep', 'tree');
    const app = 'clients/web/apps/admin/storybook/';
    write(repo, { [`${app}node_modules/left-pad/index.js`]: color('installed') });
    write(tree, { [`${app}index.js`]: '' });

    Effect.runSync(linkDependencies({ repoRoot: repo, prefix: app }, tree));
    assert.deepEqual(load(path.join(tree, app), 'left-pad'), { color: 'installed' });
  });
});

describe('storydiff in a workspace monorepo', () => {
  const repo = path.join(tmp, 'cli-repo');
  const app = path.join(repo, 'apps', 'web');
  const git = gitIn(repo);

  before(() => {
    // The story's color comes from a workspace package, which the app resolves through its node_modules.
    write(repo, {
      '.gitignore': 'node_modules/\n.storydiff/\nstorybook-static/\nstories.json\n',
      'package.json': JSON.stringify({ name: 'acme', private: true, workspaces: ['apps/*', 'packages/*'] }),
      'packages/ui/package.json': pkg('@acme/ui'),
      'packages/ui/index.js': color('#ff0000'),
      'apps/web/build-workspace.ts': `import fs from 'node:fs';
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
const { color } = createRequire(import.meta.url)('@acme/ui');
fs.writeFileSync('stories.json', JSON.stringify([{ id: 'ui--box', title: 'UI/Box', name: 'Box', width: 100, height: 20, color }]));
execFileSync(process.execPath, ['build.ts'], { stdio: 'inherit' });
`,
      'node_modules/@acme/ui': ['link', '../../packages/ui'],
      'apps/web/node_modules/@acme/ui': ['link', '../../../../packages/ui'],
    });
    for (const file of ['build.ts', 'font.woff2']) fs.copyFileSync(path.join(root, '__tests__', 'fixture', file), path.join(app, file));
    git('init', '-q', '-b', 'main');
    git('add', '-A');
    git('commit', '-q', '-m', 'base');
    // The change is in the workspace package, not in the app.
    fs.writeFileSync(path.join(repo, 'packages', 'ui', 'index.js'), color('#0000ff'));
  });

  it('builds the base with the base commit of the workspace package', () => {
    const r = ok(
      script('cli.ts', ['HEAD', '--build-command', 'node build-workspace.ts', '--no-open', '--themes', 'light', '--no-a11y'], app),
    );
    assert.match(r.stdout, /Workspace packages from [0-9a-f]{7}: packages\/ui/);
    assert.ok(r.stdout.includes('1 changed · 0 added · 0 removed · 0 unchanged'), r.stdout);
    const report = readJson<Report>(path.join(app, '.storydiff', 'out', 'report.json'));
    assert.equal(report.items[0]?.status, 'changed');
    assert.equal(git('worktree', 'list').stdout.trim().split('\n').length, 1);
  });
});
