// End-to-end tests: a fixture Storybook with known components goes through the real scripts
// (Chromium screenshots included) and the results are compared with exact expected values.
//
//   npm test        (needs Chromium: npx playwright install chromium)
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { pad, parseArgs, readPng, safe, type ManifestEntry, type Report, type ReportItem } from '../scripts/lib.mts';
import { PNG } from 'pngjs';

const root = path.resolve(import.meta.dirname, '..');
const fixtureBuild = path.join(import.meta.dirname, 'fixture', 'build.mjs');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'storydiff-test-'));
after(() => fs.rmSync(tmp, { recursive: true, force: true }));

interface FixtureStory {
  id: string;
  title: string;
  name: string;
  width: number;
  height: number;
  color: string;
  darkColor?: string;
  dot?: number;
}

// The components on the base branch…
const BASE: FixtureStory[] = [
  { id: 'button--primary', title: 'UI/Button', name: 'Primary', width: 200, height: 40, color: '#ff0000' },
  { id: 'button--ghost', title: 'UI/Button', name: 'Ghost', width: 200, height: 40, color: '#808080' },
  { id: 'button--all-variants', title: 'UI/Button', name: 'All Variants', width: 400, height: 40, color: '#ff0000' },
  { id: 'card--default', title: 'UI/Card', name: 'Default', width: 300, height: 100, color: '#00aa00' },
  { id: 'badge--tiny', title: 'UI/Badge', name: 'Tiny', width: 100, height: 20, color: '#ffcc00' },
  { id: 'switch--on', title: 'UI/Switch', name: 'On', width: 64, height: 32, color: '#2222ff', darkColor: '#111111' },
  { id: 'legacy--old', title: 'UI/Legacy', name: 'Old', width: 80, height: 80, color: '#aa00aa' },
];
// …and what the pull request does to them.
const HEAD: FixtureStory[] = [
  { ...BASE[0], color: '#0000ff' }, // Button/Primary: recolored
  BASE[1], // Button/Ghost: untouched
  { ...BASE[2], color: '#0000ff' }, // "All Variants": recolored, but ignored by name
  { ...BASE[3], height: 140 }, // Card: 40px taller
  { ...BASE[4], dot: 2 }, // Badge: a 2×2px mark, below the reporting threshold
  { ...BASE[5], darkColor: '#eeeeee' }, // Switch: changed in the dark theme only
  // Legacy/Old: deleted
  { id: 'tooltip--new', title: 'UI/Tooltip', name: 'New <b>&', width: 120, height: 30, color: '#00aaaa' }, // added
];
// Screenshots are taken at 2x on a 1280px wide page, and a story's root spans the page.
const SCALE = 2;
const PAGE_WIDTH = 1280 * SCALE;

interface Result {
  status: number | null;
  stdout: string;
  stderr: string;
}
function run(command: string, args: string[], cwd: string, env: NodeJS.ProcessEnv = {}): Result {
  const r = spawnSync(command, args, {
    cwd,
    encoding: 'utf8',
    env: { ...process.env, NODE_OPTIONS: '--disable-warning=ExperimentalWarning', ...env },
  });
  return { status: r.status, stdout: r.stdout, stderr: r.stderr };
}
const script = (name: string, args: string[], cwd: string, env: NodeJS.ProcessEnv = {}): Result =>
  run(process.execPath, [path.join(root, 'scripts', name), ...args], cwd, env);
function ok(r: Result): Result {
  assert.equal(r.status, 0, `exited ${r.status}\n${r.stdout}\n${r.stderr}`);
  return r;
}
/** Build the fixture Storybook for `stories` in `dir` (into dir/storybook-static). */
function buildStorybook(dir: string, stories: FixtureStory[]): void {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'stories.json'), JSON.stringify(stories, null, 2));
  ok(run(process.execPath, [fixtureBuild], dir));
}

describe('lib', () => {
  it('safe() keeps only filename-safe characters', () => {
    assert.equal(safe('ui/button--primary__dark mode'), 'ui-button--primary__dark-mode');
  });
  it('parseArgs() reads values and bare flags', () => {
    assert.deepEqual(parseArgs(['--out', 'dir', '--cleanup', '--themes', 'light,dark']), {
      out: 'dir',
      cleanup: true,
      themes: 'light,dark',
    });
  });
  it('pad() keeps the image top-left and fills the rest', () => {
    const src = new PNG({ width: 1, height: 1 });
    src.data.set([10, 20, 30, 255]);
    const out = pad(src, 2, 2, [1, 2, 3, 4]);
    assert.deepEqual([...out.data.subarray(0, 4)], [10, 20, 30, 255]);
    assert.deepEqual([...out.data.subarray(12, 16)], [1, 2, 3, 4]);
  });
});

describe('capture → diff → reports', () => {
  const work = path.join(tmp, 'pipeline');
  const out = path.join(work, 'out');
  let report: Report;
  const item = (id: string, theme: string): ReportItem => {
    const found = report.items.find((i) => i.id === id && i.theme === theme);
    assert.ok(found, `${id} [${theme}] is missing from the report`);
    return found;
  };

  before(() => {
    for (const [side, stories] of [['base', BASE], ['head', HEAD]] as const) {
      buildStorybook(path.join(work, side), stories);
      ok(script('capture.mts', ['--static', path.join(work, side, 'storybook-static'), '--out', path.join(work, `shots-${side}`), '--themes', 'light,dark'], work));
    }
    ok(script('diff.mts', ['--base', path.join(work, 'shots-base'), '--head', path.join(work, 'shots-head'), '--out', out], work));
    report = JSON.parse(fs.readFileSync(path.join(out, 'report.json'), 'utf8')) as Report;
  });

  it('captures every story in every theme, except docs and ignored names', () => {
    const manifest = JSON.parse(fs.readFileSync(path.join(work, 'shots-base', 'manifest.json'), 'utf8')) as ManifestEntry[];
    const captured = manifest.map((m) => `${m.id}__${m.theme}`).sort();
    const expected = BASE.filter((s) => s.name !== 'All Variants').flatMap((s) => [`${s.id}__dark`, `${s.id}__light`]).sort();
    assert.deepEqual(captured, expected);
    assert.ok(manifest.every((m) => m.file && !m.error));
  });

  it('screenshots the story root at 2x', () => {
    const png = readPng(path.join(work, 'shots-base', 'button--primary__light.png'));
    assert.deepEqual([png.width, png.height], [PAGE_WIDTH, 40 * SCALE]);
    assert.deepEqual([...png.data.subarray(0, 4)], [255, 0, 0, 255]); // the red button
  });

  it('applies the theme', () => {
    const light = readPng(path.join(work, 'shots-base', 'switch--on__light.png'));
    const dark = readPng(path.join(work, 'shots-base', 'switch--on__dark.png'));
    assert.deepEqual([...light.data.subarray(0, 4)], [0x22, 0x22, 0xff, 255]);
    assert.deepEqual([...dark.data.subarray(0, 4)], [0x11, 0x11, 0x11, 255]);
  });

  it('counts the totals', () => {
    assert.deepEqual(report.totals, { changed: 5, added: 2, removed: 2, unchanged: 5 });
  });

  it('reports a recolored component with the exact number of changed pixels', () => {
    for (const theme of ['light', 'dark']) {
      const i = item('button--primary', theme);
      assert.equal(i.status, 'changed');
      assert.equal(i.diffPixels, 200 * 40 * SCALE * SCALE);
      assert.equal(i.sizeChanged, false);
      for (const file of Object.values(i.images!)) assert.ok(fs.existsSync(path.join(out, file)), file);
    }
  });

  it('leaves an untouched component unchanged', () => {
    const i = item('button--ghost', 'light');
    assert.equal(i.status, 'unchanged');
    assert.equal(i.diffPixels, 0);
    assert.equal(i.images, undefined);
  });

  it('flags a resized component and pads the diff to the larger size', () => {
    const i = item('card--default', 'light');
    assert.equal(i.status, 'changed');
    assert.equal(i.sizeChanged, true);
    const diff = readPng(path.join(out, i.images!.diff!));
    assert.deepEqual([diff.width, diff.height], [PAGE_WIDTH, 140 * SCALE]);
    assert.equal(readPng(path.join(out, i.images!.before!)).height, 100 * SCALE);
  });

  it('ignores a change below min-diff-pixels', () => {
    const i = item('badge--tiny', 'light');
    assert.equal(i.diffPixels, 2 * 2 * SCALE * SCALE); // 16 < 20
    assert.equal(i.status, 'unchanged');
  });

  it('reports that small change once the threshold is lowered', () => {
    const strict = path.join(work, 'out-strict');
    ok(script('diff.mts', ['--base', path.join(work, 'shots-base'), '--head', path.join(work, 'shots-head'), '--out', strict], work, { MIN_DIFF_PIXELS: '10' }));
    const strictReport = JSON.parse(fs.readFileSync(path.join(strict, 'report.json'), 'utf8')) as Report;
    assert.equal(strictReport.items.find((i) => i.id === 'badge--tiny' && i.theme === 'light')!.status, 'changed');
    assert.equal(strictReport.totals.changed, 7);
  });

  it('diffs each theme on its own', () => {
    assert.equal(item('switch--on', 'light').status, 'unchanged');
    const dark = item('switch--on', 'dark');
    assert.equal(dark.status, 'changed');
    assert.equal(dark.diffPixels, 64 * 32 * SCALE * SCALE);
  });

  it('reports added and removed stories', () => {
    assert.deepEqual(item('tooltip--new', 'dark').images, { after: 'tooltip--new__dark.after.png' });
    assert.equal(item('tooltip--new', 'dark').status, 'added');
    assert.deepEqual(item('legacy--old', 'light').images, { before: 'legacy--old__light.before.png' });
    assert.equal(item('legacy--old', 'light').status, 'removed');
  });

  it('never reports an ignored story', () => {
    assert.ok(!report.items.some((i) => i.id === 'button--all-variants'));
  });

  describe('HTML report', () => {
    let html: string;
    before(() => {
      ok(script('html-report.mts', ['--report', path.join(out, 'report.json')], work, {
        GITHUB_REPOSITORY: 'acme/app', PR_NUMBER: '7', HEAD_SHA: 'abcdef1234567890', GITHUB_STEP_SUMMARY: '',
      }));
      html = fs.readFileSync(path.join(out, 'storydiff-report.html'), 'utf8');
    });

    it('has a card per story with images and lists the unchanged ones', () => {
      for (const status of ['changed', 'added', 'removed'] as const) {
        assert.equal(html.split(`<article class="card" data-status="${status}"`).length - 1, report.totals[status], status);
      }
      assert.match(html, /5 stories without visual changes/);
      // 5 changed × (before, after, diff) + 2 added + 2 removed
      assert.equal(html.split('src="data:image/png;base64,').length - 1, 5 * 3 + 2 + 2);
    });

    it('is self-contained', () => {
      assert.doesNotMatch(html, /<(img|script|link)[^>]+(src|href)="(?!data:)/);
    });

    it('escapes story names', () => {
      assert.ok(html.includes('UI/Tooltip › New &#60;b&#62;&#38;'));
      assert.ok(!html.includes('New <b>&'));
    });

    it('links the pull request and shows how to approve', () => {
      assert.ok(html.includes('https://github.com/acme/app/pull/7'));
      assert.ok(html.includes('<code>abcdef1</code>'));
      assert.ok(html.includes('<code>approve changes UI/Button › Primary</code>'));
    });

    it('shows no approval hint outside a pull request', () => {
      const local = path.join(work, 'local.html');
      ok(script('html-report.mts', ['--report', path.join(out, 'report.json'), '--out', local], work, {
        GITHUB_REPOSITORY: '', PR_NUMBER: '', HEAD_SHA: '', STORYDIFF_LABEL: 'working tree vs main',
      }));
      const page = fs.readFileSync(local, 'utf8');
      assert.ok(!page.includes('approve changes'));
      assert.ok(page.includes('working tree vs main'));
    });
  });

  describe('PR comment and status (dry run)', () => {
    const evaluate = (approvals?: string): string =>
      ok(script('evaluate.mts', [], work, {
        REPORT: path.join(out, 'report.json'), DRY_RUN: '1', GITHUB_TOKEN: 'x', GITHUB_REPOSITORY: 'acme/app', PR_NUMBER: '7',
        HEAD_SHA: 'abcdef1234567890', ...(approvals ? { APPROVALS: approvals } : {}),
      })).stdout;

    it('blocks until the changes are approved', () => {
      const body = evaluate();
      assert.match(body, /🔴 \*\*5\*\* changed · 🟢 \*\*2\*\* added · ⚪ \*\*2\*\* removed · 5 unchanged · `abcdef1`/);
      assert.match(body, /\*\*5 visual changes need approval\*\*/);
      assert.ok(body.includes('```\napprove changes UI/Button\napprove changes UI/Card\napprove changes UI/Switch\n```'));
      assert.match(body, /status=failure · 5 visual change\(s\) need approval/);
    });

    it('counts a component approval for all its stories and themes', () => {
      const body = evaluate('UI/Button');
      assert.match(body, /\*\*3 visual changes need approval\*\*/);
      assert.match(body, /### ✅ Changed — approved/);
      assert.match(body, /status=failure · 3 visual change\(s\) need approval/);
    });

    it('passes once everything is approved, however the approval is written', () => {
      const body = evaluate('ui/button,UI/Card > Default,UI/Switch › On');
      assert.match(body, /✅ All 5 visual changes approved\./);
      assert.match(body, /status=success · All 5 visual change\(s\) approved/);
    });

    it('never blocks on added or removed stories alone', () => {
      const only = path.join(work, 'added-removed.json');
      const items = report.items.filter((i) => i.status !== 'changed');
      fs.writeFileSync(only, JSON.stringify({ ...report, items, totals: { ...report.totals, changed: 0 } }));
      const body = ok(script('evaluate.mts', [], work, {
        REPORT: only, DRY_RUN: '1', GITHUB_TOKEN: 'x', GITHUB_REPOSITORY: 'acme/app', PR_NUMBER: '7',
      })).stdout;
      assert.match(body, /status=success · No changes needing approval/);
    });
  });
});

describe('upload cleanup', () => {
  // A stand-in for the GitHub CLI that records how it was called.
  const bin = path.join(tmp, 'bin');
  const calls = path.join(tmp, 'gh-calls.log');
  const cleanup = (cwd: string): Result =>
    script('publish-attachments.mts', ['--cleanup'], cwd, {
      PATH: `${bin}${path.delimiter}${process.env.PATH}`, GH_CALLS: calls, GITHUB_REPOSITORY: 'acme/app', PR_NUMBER: '7',
    });

  before(() => {
    fs.mkdirSync(bin, { recursive: true });
    fs.writeFileSync(
      path.join(bin, 'gh'),
      '#!/bin/sh\nif [ "$1 $2 $3" = "pr comment --help" ]; then echo "--attach"; exit 0; fi\necho "$*" >> "$GH_CALLS"\n',
      { mode: 0o755 },
    );
  });

  it('does nothing when the run failed before a report existed', () => {
    const cwd = path.join(tmp, 'no-report');
    fs.mkdirSync(cwd);
    ok(cleanup(cwd));
    assert.ok(!fs.existsSync(calls));
  });

  it('deletes the temporary upload comments', () => {
    const cwd = path.join(tmp, 'uploaded');
    fs.mkdirSync(path.join(cwd, '.storydiff', 'out'), { recursive: true });
    fs.writeFileSync(path.join(cwd, '.storydiff', 'out', 'upload-comments.json'), '["101","102"]');
    ok(cleanup(cwd));
    assert.deepEqual(fs.readFileSync(calls, 'utf8').trim().split('\n'), [
      'api --method DELETE repos/acme/app/issues/comments/101',
      'api --method DELETE repos/acme/app/issues/comments/102',
    ]);
  });
});

describe('storydiff CLI', () => {
  const repo = path.join(tmp, 'repo');
  const app = path.join(repo, 'apps', 'web'); // a package inside the repo, like a monorepo
  const git = (...args: string[]): Result =>
    ok(run('git', ['-c', 'user.name=test', '-c', 'user.email=test@example.com', '-c', 'commit.gpgsign=false', ...args], repo));
  const cli = (...args: string[]): Result =>
    script('cli.mts', [...args, '--build-command', 'node build.mjs', '--no-open'], app);
  const SUMMARY = '5 changed · 2 added · 2 removed · 5 unchanged';

  before(() => {
    fs.mkdirSync(app, { recursive: true });
    fs.copyFileSync(fixtureBuild, path.join(app, 'build.mjs'));
    fs.writeFileSync(path.join(app, 'stories.json'), JSON.stringify(BASE, null, 2));
    fs.writeFileSync(path.join(repo, '.gitignore'), '.storydiff/\nstorybook-static/\n');
    git('init', '-q', '-b', 'main');
    git('add', '-A');
    git('commit', '-q', '-m', 'base');
    git('checkout', '-q', '-b', 'feature');
    // The pull request's changes, left uncommitted.
    fs.writeFileSync(path.join(app, 'stories.json'), JSON.stringify(HEAD, null, 2));
  });

  it('compares the working tree with the default branch', () => {
    const r = ok(cli());
    assert.ok(r.stdout.includes(SUMMARY), r.stdout);
    const report = JSON.parse(fs.readFileSync(path.join(app, '.storydiff', 'out', 'report.json'), 'utf8')) as Report;
    assert.deepEqual(report.totals, { changed: 5, added: 2, removed: 2, unchanged: 5 });
    const html = fs.readFileSync(path.join(app, '.storydiff', 'out', 'storydiff-report.html'), 'utf8');
    assert.match(html, /working tree \(feature\) vs main @ [0-9a-f]{7}/);
  });

  it('leaves the working tree and the worktree list as they were', () => {
    assert.equal(git('status', '--short').stdout.trim(), 'M apps/web/stories.json');
    assert.equal(git('worktree', 'list').stdout.trim().split('\n').length, 1);
  });

  it('takes the branch as an argument and reuses the cached base', () => {
    const r = ok(cli('main'));
    assert.match(r.stdout, /Reusing the cached screenshots/);
    assert.ok(r.stdout.includes(SUMMARY), r.stdout);
  });

  it('compares with the fork point of the branch, not its tip', () => {
    // main moves on after the feature branch forked off; the report must not change.
    git('stash', '-q');
    git('checkout', '-q', 'main');
    fs.writeFileSync(path.join(app, 'stories.json'), JSON.stringify([BASE[1]], null, 2));
    git('commit', '-q', '-am', 'main moves on');
    git('checkout', '-q', 'feature');
    git('stash', 'pop', '-q');
    assert.ok(ok(cli('main')).stdout.includes(SUMMARY));
  });

  it('exits 1 with --fail-on-changes when stories changed', () => {
    const r = cli('--fail-on-changes');
    assert.equal(r.status, 1);
    assert.ok(r.stdout.includes(SUMMARY), r.stdout);
  });

  it('reports no changes for a clean tree', () => {
    git('stash', '-q');
    try {
      const r = ok(cli('--fail-on-changes'));
      assert.ok(r.stdout.includes('0 changed · 0 added · 0 removed · 12 unchanged'), r.stdout);
    } finally {
      git('stash', 'pop', '-q');
    }
  });

  it('rejects an unknown branch', () => {
    const r = cli('no-such-branch');
    assert.equal(r.status, 1);
    assert.match(r.stderr, /Unknown branch or ref: no-such-branch/);
  });

  it('prints help', () => {
    assert.match(ok(cli('--help')).stdout, /Usage: storydiff \[branch\] \[options\]/);
  });
});

describe('npm package', () => {
  it('builds a runnable dist/cli.mjs', () => {
    ok(run('npm', ['run', 'build'], root));
    const built = fs.readFileSync(path.join(root, 'dist', 'cli.mjs'), 'utf8');
    assert.ok(built.startsWith('#!/usr/bin/env node'));
    assert.ok(built.includes('./lib.mjs') && !built.includes('./lib.mts'));
    assert.match(ok(run(process.execPath, [path.join(root, 'dist', 'cli.mjs'), '--help'], root)).stdout, /Usage: storydiff/);
  });

  it('stays on 0.x.x', () => {
    const { version } = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')) as { version: string };
    assert.match(version, /^0\.\d+\.\d+/);
  });
});
