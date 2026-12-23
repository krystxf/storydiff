// The file each story of report.json comes from: how index.json's importPath becomes a path from the
// repository's root, what is not believed, which side decides, and that no look depends on it.
//
//   npm test        (needs Chromium: npx playwright install chromium)

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { before, describe, it, type TestContext } from 'node:test';

import { PNG } from 'pngjs';

import type { ManifestEntry, Report } from '../src/lib.ts';
import { parseReport } from '../src/report-check.ts';
import { storyFiles } from '../src/story-file.ts';
import {
  BASE,
  HEAD,
  PR_ENV,
  buildStorybook,
  fixtureRepo,
  gitIn,
  ok,
  readJson,
  runEffect,
  script,
  tempDir,
  type FixtureStory,
} from './helpers.ts';

const tmp = tempDir('storydiff-story-file-');
const repo = path.join(tmp, 'repo');

function write(file: string, text = ''): void {
  fs.mkdirSync(path.dirname(path.join(repo, file)), { recursive: true });
  fs.writeFileSync(path.join(repo, file), text);
}

describe('storyFiles', () => {
  before(() => {
    for (const file of [
      'apps/web/src/A.stories.tsx',
      'apps/web/src/B.stories.tsx',
      'packages/ui/C.stories.tsx',
      ' first/Space.stories.tsx',
      // Fewer than apps/web has, and as many: files of the same names.
      'apps/admin/src/A.stories.tsx',
      'apps/evil/pay/P.stories.tsx',
      'apps/pay/pay/P.stories.tsx',
      'apps/web/src/line\nend.stories.tsx',
    ])
      write(file);
    write('.gitignore', 'generated/\n');
    write('apps/web/generated/G.stories.tsx');
    write('../outside.stories.tsx');
    fs.symlinkSync('A.stories.tsx', path.join(repo, 'apps/web/src/Link.stories.tsx'));
    const git = gitIn(repo);
    git('init', '-q', '-b', 'main');
    git('add', '-A');
    git('commit', '-q', '-m', 'stories');
    write('apps/evil/src/A.stories.tsx'); // what a build can write, and add to git's index
    write('apps/evil/src/B.stories.tsx');
    write('apps/evil/src/Staged.stories.tsx');
    git('add', 'apps/evil/src');
  });

  /** The files of an index with these import paths, and the warnings. */
  async function find(t: TestContext, importPaths: unknown[], checkout = repo) {
    const warn = t.mock.method(console, 'warn', () => {});
    const stories = importPaths.map((importPath, i) => ({ id: String(i), importPath }));
    const files = await runEffect(storyFiles(stories, checkout));
    const warnings = warn.mock.calls.map((call) => String(call.arguments[0]));
    warn.mock.restore();
    return { files: importPaths.map((_, i) => files.get(String(i))), warnings };
  }

  it("gives paths from the repository's root, for files next to the Storybook and in other packages", async (t) => {
    assert.deepEqual(await find(t, ['./src/A.stories.tsx', '../../packages/ui/C.stories.tsx', './src/../src/B.stories.tsx']), {
      files: ['apps/web/src/A.stories.tsx', 'packages/ui/C.stories.tsx', 'apps/web/src/B.stories.tsx'],
      warnings: [],
    });
    // The same file from every folder that is this deep: no doubt about it.
    assert.deepEqual((await find(t, ['../../packages/ui/C.stories.tsx'])).files, ['packages/ui/C.stories.tsx']);
    assert.deepEqual((await find(t, ['./ first/Space.stories.tsx'])).files, [' first/Space.stories.tsx']);
  });

  it('gives the same from any folder of the checkout', async (t) => {
    const all = ['./src/A.stories.tsx', './src/B.stories.tsx'];
    for (const checkout of ['apps/web', 'apps/evil'])
      assert.deepEqual((await find(t, all, path.join(repo, checkout))).files, ['apps/web/src/A.stories.tsx', 'apps/web/src/B.stories.tsx']);
  });

  it('takes the folder that has most of the files, and none for a file that two such folders have', async (t) => {
    assert.deepEqual((await find(t, ['./src/A.stories.tsx', './src/B.stories.tsx'])).files[0], 'apps/web/src/A.stories.tsx');
    // apps/evil and apps/pay have it: which one is meant, nobody can say.
    assert.deepEqual((await find(t, ['./pay/P.stories.tsx'])).files, [undefined]);
    // apps/web has the one and packages/ui the other: each file is there once, and still either can be a look-alike.
    assert.deepEqual((await find(t, ['./src/B.stories.tsx', './C.stories.tsx'])).files, [undefined, undefined]);
  });

  it('knows only the files of the commit, not what a build wrote or added', async (t) => {
    assert.deepEqual((await find(t, ['./src/A.stories.tsx', './src/B.stories.tsx', './src/Staged.stories.tsx'])).files, [
      'apps/web/src/A.stories.tsx',
      'apps/web/src/B.stories.tsx',
      undefined,
    ]);
  });

  for (const [name, importPath] of Object.entries({
    'a path out of the repository': '../../../outside.stories.tsx',
    'a path far out of it': '../../../../../../../../../../etc/passwd',
    'an absolute path': '/src/A.stories.tsx',
    'a file that does not exist': './src/Nope.stories.tsx',
    'a file that git ignores': './generated/G.stories.tsx',
    'a folder': './src',
    'the folder itself': '.',
    nothing: '',
    'a link': './src/Link.stories.tsx',
    'a name in other case': './src/a.stories.tsx',
    backslashes: String.raw`.\src\A.stories.tsx`,
    'a file with a line end in its name': './src/line\nend.stories.tsx',
    'an escape sequence for the terminal': './src/\u009b2JA.stories.tsx',
    'a virtual module': 'virtual:/@storybook/stories.js',
    'a file inside .git': '../../.git/config',
    'an enormous string': `./${'a/'.repeat(5_000_000)}`,
    'a number': 7,
    null: null,
  })) {
    it(`drops ${name}, with a warning, and keeps the others`, async (t) => {
      const { files, warnings } = await find(t, ['./src/A.stories.tsx', './src/B.stories.tsx', importPath]);
      assert.deepEqual(files, ['apps/web/src/A.stories.tsx', 'apps/web/src/B.stories.tsx', undefined]);
      assert.equal(warnings.length, 1);
      assert.ok(warnings[0].length < 250 && !/\p{Cc}/u.test(warnings[0]), warnings[0]);
    });
  }

  it('says nothing about an index without import paths, and names three of many', async (t) => {
    assert.deepEqual(await find(t, [undefined, undefined]), { files: [undefined, undefined], warnings: [] });
    const [warning] = (await find(t, ['a', 'b', 'c', 'd', 'e'])).warnings;
    assert.match(warning, /"a", "b", "c" and 2 more/);
  });

  it('knows no file outside a repository', async (t) => {
    assert.deepEqual((await find(t, ['./outside.stories.tsx'], tmp)).files, [undefined]);
  });
});

describe('capture.ts', () => {
  it('records the same file wherever the build writes to, with files of the same name elsewhere', () => {
    const root = path.join(tmp, 'static-dir');
    const names = ['A', 'B'].map((name) => `pay/${name}.stories.tsx`);
    for (const file of [`apps/web/${names[0]}`, `apps/web/${names[1]}`, `apps/evil/${names[0]}`]) {
      fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
      fs.writeFileSync(path.join(root, file), '');
    }
    const git = gitIn(root);
    git('init', '-q');
    git('add', '-A');
    git('commit', '-q', '-m', 'stories');
    fs.writeFileSync(path.join(root, 'apps/evil', names[1]), ''); // by the build, not in the commit
    // An ignored story counts for finding the folder: the pull request can set the ignored names too.
    const stories = [BASE[0], { ...BASE[1], name: 'All Variants' }].map((story, i) => ({ ...story, importPath: `./${names[i]}` }));
    for (const dir of ['apps/web', 'apps/evil', '.']) {
      buildStorybook(path.join(root, dir), stories);
      ok(script('capture.ts', ['--static', path.join(dir, 'storybook-static'), '--out', 'shots', '--no-a11y'], root));
      const manifest = readJson<ManifestEntry[]>(path.join(root, 'shots', 'manifest.json'));
      assert.deepEqual(
        manifest.map((m) => m.storyFile),
        [`apps/web/${names[0]}`],
        dir,
      );
    }
  });
});

describe('the file in report.json', () => {
  const cli = path.join(tmp, 'cli');
  const app = path.join(cli, 'apps', 'web');
  const out = path.join(app, '.storydiff', 'out');
  const [first, moved, ...rest] = BASE.filter(({ id, name }) => name !== 'All Variants' && HEAD.some((story) => story.id === id));
  const removed = BASE.find((story) => !HEAD.some(({ id }) => id === story.id));
  const added = HEAD.find((story) => !BASE.some(({ id }) => id === story.id));
  assert.ok(removed && added && rest.length);
  const at = (story: FixtureStory, importPath: string): FixtureStory => ({ ...story, importPath });
  let report: Report;
  let stderr = '';
  const fileOf = (id: string): Report['items'][number]['file'][] => [
    ...new Set(report.items.filter((i) => i.id === id).map((i) => i.file)),
  ];

  before(() => {
    fixtureRepo(cli, app);
    const git = gitIn(cli);
    const setStories = (stories: FixtureStory[]): void => fs.writeFileSync(path.join(app, 'stories.json'), JSON.stringify(stories));
    const file = (name: string): void => {
      fs.mkdirSync(path.dirname(path.join(app, name)), { recursive: true });
      fs.writeFileSync(path.join(app, name), '');
    };
    for (const name of ['pay/First.stories.tsx', 'pay/Moved.stories.tsx', 'pay/Removed.stories.tsx']) file(name);
    setStories([
      at(first, './pay/First.stories.tsx'),
      at(moved, './pay/Moved.stories.tsx'),
      at(removed, './pay/Removed.stories.tsx'),
      rest[0],
    ]);
    git('add', '-A');
    git('commit', '-q', '-m', 'files');
    fs.renameSync(path.join(app, 'pay/Moved.stories.tsx'), path.join(app, 'Moved.stories.tsx'));
    fs.rmSync(path.join(app, 'pay/Removed.stories.tsx'));
    file('mine/Added.stories.tsx');
    // The first story claims a file of the author's own; the last one names a file outside.
    setStories([
      { ...at(first, './mine/Added.stories.tsx'), color: '#123456' },
      at(moved, './Moved.stories.tsx'),
      at(added, './mine/Added.stories.tsx'),
      at(rest[0], '../../../etc/passwd'),
    ]);
    git('add', '-A');
    git('commit', '-q', '-m', 'change');
    const run = ok(script('cli.ts', ['HEAD~1', '--build-command', 'node build.ts', '--no-open', '--no-a11y'], app));
    stderr = run.stderr;
    report = readJson<Report>(path.join(out, 'report.json'));
  });

  it("is the base's for a story that the base has, whatever the pull request says", () => {
    assert.deepEqual(fileOf(first.id), ['apps/web/pay/First.stories.tsx']);
    assert.deepEqual(fileOf(moved.id), ['apps/web/pay/Moved.stories.tsx'], 'a moved story stays with its owner until it is merged');
    assert.deepEqual(fileOf(removed.id), ['apps/web/pay/Removed.stories.tsx']);
  });

  it("is the head's for an added story, and null when no file is known", () => {
    assert.deepEqual(fileOf(added.id), ['apps/web/mine/Added.stories.tsx']);
    assert.deepEqual(fileOf(rest[0].id), [null]);
    assert.match(stderr, /no file is recorded for the stories of "..\/..\/..\/etc\/passwd"/);
  });

  it('is not taken from the head when the base names no file', () => {
    const dir = path.join(tmp, 'diff');
    for (const [side, storyFile] of [
      ['base', undefined],
      ['head', 'mine/A.stories.tsx'],
    ] as const) {
      fs.mkdirSync(path.join(dir, side), { recursive: true });
      fs.writeFileSync(path.join(dir, side, 'a.png'), PNG.sync.write(new PNG({ width: 1, height: 1 })));
      const entry: ManifestEntry = { id: 'a--a', title: 'A', name: 'A', theme: 'light', file: 'a.png', storyFile };
      fs.writeFileSync(path.join(dir, side, 'manifest.json'), JSON.stringify([entry]));
    }
    ok(script('diff.ts', ['--base', path.join(dir, 'base'), '--head', path.join(dir, 'head'), '--out', path.join(dir, 'out')], dir));
    const [item] = readJson<Report>(path.join(dir, 'out', 'report.json')).items;
    assert.equal(item.status, 'unchanged');
    assert.equal(item.file, null);
  });

  it('changes no look, page or comment: a report without it gives the same', () => {
    assert.ok(report.items.some((i) => i.status === 'changed' && i.file));
    /** The looks to approve, the page's data and the comment that the actions' scripts make of a report. */
    const madeOf = (name: string, isWithFiles: boolean) => {
      const dir = path.join(tmp, name);
      fs.cpSync(out, dir, { recursive: true });
      const json = path.join(dir, 'report.json');
      const items = report.items.map(({ file, ...item }) => (isWithFiles ? { ...item, file } : item));
      fs.writeFileSync(json, JSON.stringify({ ...report, items }));
      const html = path.join(dir, 'page.html');
      ok(script('html-report.ts', ['--report', json, '--out', html], dir, PR_ENV));
      ok(script('evaluate.ts', ['--record-looks'], dir, { REPORT: json }));
      const comment = ok(script('evaluate.ts', [], dir, { ...PR_ENV, REPORT: json, GITHUB_TOKEN: 'x', DRY_RUN: '1' })).stdout;
      return {
        page: fs.readFileSync(html, 'utf8').replace(/"generated":"[^"]*"/, ''),
        looks: parseReport(fs.readFileSync(json, 'utf8')).items.map((i) => i.look),
        comment,
      };
    };
    const withFiles = madeOf('with', true);
    assert.ok(withFiles.looks.some((look) => typeof look === 'string'));
    assert.deepEqual(withFiles, madeOf('without', false));
  });
});
