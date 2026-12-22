// The storydiff CLI end to end, on a git repository with the fixture Storybook (base on main,
// the changes uncommitted on a feature branch), and the npm package it is published as.
//
//   pnpm --filter storydiff-cli test
//   (needs Chromium: cd packages/cli && pnpm exec playwright install chromium)

import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { before, describe, it } from 'node:test';
import { pathToFileURL } from 'node:url';

import { readJson, type Report } from '../src/lib.ts';
import { BASE, HEAD, fixtureRepo, gitIn, isRunning, ok, root, run, script, tempDir, withBuildLock, type Result } from './helpers.ts';

const tmp = tempDir('storydiff-cli-');

describe('storydiff CLI', () => {
  const repo = path.join(tmp, 'repo');
  const app = path.join(repo, 'apps', 'web'); // a package inside the repo, like a monorepo
  const git = gitIn(repo);
  const cli = (...args: string[]): Result => script('cli.ts', [...args, '--build-command', 'node build.ts', '--no-open'], app);
  const SUMMARY = '5 changed · 2 added · 2 removed · 5 unchanged';

  before(() => {
    fixtureRepo(repo, app);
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
    assert.match(html, /"label":"working tree \(feature\) vs main @ [0-9a-f]{7}"/);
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

  it('takes the base screenshots again when what they depend on changed', () => {
    const reused = (r: Result): boolean => /Reusing the cached screenshots/.test(r.stdout);
    assert.ok(reused(ok(cli('main'))));
    // Another set of skipped stories, a11y off, another build command: each has screenshots of its own.
    assert.ok(!reused(ok(cli('main', '--ignore-story-names', 'Nothing'))));
    assert.ok(reused(ok(cli('main', '--ignore-story-names', 'Nothing'))));
    assert.ok(!reused(ok(cli('main', '--no-a11y'))));
    assert.ok(!reused(ok(script('cli.ts', ['main', '--build-command', 'node ./build.ts', '--no-open'], app))));
    assert.ok(!reused(ok(cli('main'))));
    assert.ok(reused(ok(cli('main'))));
    // A cache without its cache.json (one from an older version, or a copy that was interrupted) is not used.
    const cache = path.join(app, '.storydiff', 'cache');
    const dir = fs.readdirSync(cache).find((d) => fs.existsSync(path.join(cache, d, 'cache.json')))!;
    const { inputs } = readJson<{ inputs: Record<string, unknown> }>(path.join(cache, dir, 'cache.json'));
    assert.deepEqual(Object.keys(inputs), [
      'base',
      'folder',
      'buildCommand',
      'staticDir',
      'themes',
      'ignoreStoryNames',
      'a11y',
      'baseInstall',
      'storydiff',
      'playwright',
    ]);
    assert.equal(inputs.folder, 'apps/web/');
    fs.rmSync(path.join(cache, dir, 'cache.json'));
    const r = ok(cli('main'));
    assert.ok(!reused(r));
    assert.ok(r.stdout.includes(SUMMARY), r.stdout);
    assert.ok(!fs.readdirSync(cache).some((d) => d.endsWith('.partial')));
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

  it('prints the result as one JSON object, and nothing else, on stdout with --json', () => {
    const r = ok(cli('main', '--json'));
    const lines = r.stdout.trim().split('\n');
    assert.equal(lines.length, 1, r.stdout);
    assert.ok(r.stderr.includes(SUMMARY), 'the progress goes to stderr');
    const json: Record<string, unknown> & {
      totals: unknown;
      changes: { key: string; status: string; images: Record<string, string | undefined> }[];
      errors: unknown[];
      a11y: {
        stories: number;
        violations: number;
        new: number;
        issues: { key: string; rule: string; isNew: boolean; targets: string[] }[];
      };
      review: { result: string };
    } = JSON.parse(lines[0]);
    for (const name of ['version', 'platform', 'base', 'report', 'reportJson', 'totals', 'changes', 'errors', 'a11y', 'review'])
      assert.ok(name in json, name);
    assert.equal(json.version, 1);
    assert.equal(json.platform, 'web');
    assert.match(String(json.base), /^main@[0-9a-f]{40}$/);
    assert.ok(fs.existsSync(String(json.report)) && String(json.report).endsWith('storydiff-report.html'));
    assert.ok(fs.existsSync(String(json.reportJson)));
    assert.deepEqual(json.totals, { changed: 5, added: 2, removed: 2, unchanged: 5 });
    assert.deepEqual(json.errors, []);
    // Every story that is not unchanged, with absolute paths to its images.
    assert.equal(json.changes.length, 9);
    const primary = json.changes.find((c) => c.key === 'button--primary__light')!;
    assert.deepEqual(Object.keys(primary), ['key', 'title', 'name', 'theme', 'status', 'diffPixels', 'ratio', 'images']);
    assert.equal(primary.status, 'changed');
    for (const which of ['before', 'after', 'diff']) assert.ok(fs.existsSync(primary.images[which]!), which);
    assert.deepEqual(
      [json.a11y.stories, json.a11y.violations, json.a11y.new, json.a11y.issues.length],
      [6, 6, 4, 8], // the issues list the removed story's too
    );
    assert.deepEqual(
      json.a11y.issues.find((i) => i.key === 'card--default__light'),
      {
        ...json.a11y.issues.find((i) => i.key === 'card--default__light'),
        rule: 'image-alt',
        isNew: true,
        targets: ['#a11y-img'],
      },
    );
    assert.equal(json.review.result, 'not-run');
  });

  it('rejects an unknown branch', () => {
    const r = cli('no-such-branch');
    assert.equal(r.status, 1);
    assert.match(r.stderr, /Unknown branch or ref: no-such-branch/);
  });

  it('prints help', () => {
    assert.match(ok(cli('--help')).stdout, /Usage: storydiff \[branch\] \[options\]/);
  });

  describe('hono, which only a review needs', () => {
    /** Node options under which importing hono fails, as in a broken install. */
    const withoutHono = `--disable-warning=ExperimentalWarning --import=data:text/javascript,${encodeURIComponent(`
      import { registerHooks } from 'node:module';
      registerHooks({ resolve(name, context, next) {
        if (/^@?hono\\b/.test(name)) throw new Error('no ' + name);
        return next(name, context);
      } });`)}`;

    it('is not loaded by any other run', () => {
      ok(script('cli.ts', ['--help'], app, { NODE_OPTIONS: withoutHono }));
    });

    it('stops a review when it cannot be loaded, saying so', () => {
      const env = { NODE_OPTIONS: withoutHono, STORYDIFF_STATE_DIR: path.join(tmp, 'state') };
      const r = script('cli.ts', ['--review', '--timeout', '0.02', '--build-command', 'node build.ts', '--no-open'], app, env);
      assert.equal(r.status, 1);
      assert.match(r.stderr, /storydiff: Cannot load the server of the live stories: no @hono\/node-server\n/);
    });
  });

  it('says why --clear-approvals failed, without a stack', () => {
    const notAFolder = path.join(tmp, 'state-file');
    fs.writeFileSync(notAFolder, '');
    const r = script('cli.ts', ['--clear-approvals'], app, { STORYDIFF_STATE_DIR: notAFolder });
    assert.equal(r.status, 1);
    assert.match(r.stderr, /^\nstorydiff: Cannot clear the approvals: .*state-file/);
    assert.doesNotMatch(r.stderr, /\n +at /);
  });

  it('says in --help where approvals are kept, and what fails a check', () => {
    const help = ok(cli('--help')).stdout.replace(/\s+/g, ' ');
    assert.doesNotMatch(help, /temp folder/);
    for (const folder of ['~/Library/Application Support/storydiff', '~/.local/state/storydiff', '%LOCALAPPDATA%\\storydiff']) {
      assert.ok(help.includes(folder), folder);
    }
    assert.match(help, /STORYDIFF_STATE_DIR/);
    assert.match(
      help,
      /--fail-on-changes Exit with code 1 when stories changed or could not be captured\. Added and removed stories do not count\./,
    );
  });

  it('says in --help that commands get no keyboard input', () => {
    assert.match(
      ok(cli('--help')).stdout.replaceAll(/\s+/g, ' '),
      /it gets no keyboard input: .* npx installs a missing package without asking\./,
    );
  });

  it('accepts every option that --help lists', () => {
    const help = ok(cli('--help')).stdout;
    const options = [...help.matchAll(/^ {2}--([a-z][a-z0-9-]*)( <[^>]+>)?/gm)].flatMap(([, name, value]) =>
      value ? [`--${name}`, '1'] : [`--${name}`],
    );
    assert.ok(options.length > 20, options.join(' '));
    // Options are all read before --help is acted on: an unknown one would stop with an error.
    assert.match(ok(cli('--help', ...options)).stdout, /Usage: storydiff/);
  });

  it('rejects a --min-diff-pixels or --threshold that is not a number in range, before building anything', () => {
    for (const [flag, value, message] of [
      ['--min-diff-pixels', '1.5', '--min-diff-pixels must be a whole number of pixels, 0 or more (got "1.5")'],
      ['--min-diff-pixels', 'many', '--min-diff-pixels must be a whole number of pixels, 0 or more (got "many")'],
      ['--threshold', '2', '--threshold must be a number from 0 to 1 (got "2")'],
      ['--threshold', 'x', '--threshold must be a number from 0 to 1 (got "x")'],
    ] as const) {
      const r = cli(flag, value);
      assert.equal(r.status, 1, `${flag} ${value}`);
      assert.ok(r.stderr.includes(message), r.stderr);
      assert.doesNotMatch(r.stdout, /Building Storybook/);
    }
  });

  it('rejects --port without --review, which is what serves on it', () => {
    for (const port of ['5000', '99999']) {
      const r = cli('--port', port);
      assert.equal(r.status, 1);
      assert.equal(r.stderr, 'storydiff: --port only applies to --review. See storydiff --help.\n');
      assert.equal(r.stdout, '');
    }
  });

  it('rejects a theme name that cannot go into a file name or report key', () => {
    const r = cli('--themes', 'light,high contrast');
    assert.equal(r.status, 1);
    assert.ok(r.stderr.includes('--themes: theme "high contrast" cannot be used'), r.stderr);
    assert.ok(r.stderr.includes('(for example high-contrast)'), r.stderr);
    assert.doesNotMatch(r.stdout, /Building Storybook/);
  });

  it('rejects an unknown option instead of taking the next argument as its value', () => {
    for (const [given, near] of [
      [['--treshold', '0.2'], '--threshold'],
      [['--no-opn', 'main'], '--no-open'],
      [['--min-diff=5'], '--min-diff-pixels'],
      [['--frobnicate'], undefined],
      [['-x'], undefined],
    ] as const) {
      const r = cli(...given);
      assert.equal(r.status, 1, given.join(' '));
      assert.ok(r.stderr.includes(`unknown option ${given[0].split('=')[0]}`), r.stderr);
      if (near) assert.ok(r.stderr.includes(`did you mean ${near}?`), r.stderr);
      else assert.doesNotMatch(r.stderr, /did you mean/);
    }
  });
});

describe('a story that cannot be captured', () => {
  const repo = path.join(tmp, 'broken-repo');
  const app = path.join(repo, 'apps', 'web');
  const cli = (...args: string[]): Result => script('cli.ts', [...args, '--build-command', 'node build.ts', '--no-open'], app);

  before(() => {
    fixtureRepo(repo, app);
    // The card cannot be captured in the working tree; nothing else changed.
    const stories = BASE.map((s) => (s.id === 'card--default' ? { ...s, name: 'Default\u001b[2J', broken: true } : s));
    fs.writeFileSync(path.join(app, 'stories.json'), JSON.stringify(stories, null, 2));
  });

  it('is reported as not captured, not as removed, and fails --fail-on-changes', () => {
    const r = cli('HEAD', '--fail-on-changes', '--json');
    assert.equal(r.status, 1, r.stderr);
    assert.ok(r.stderr.includes('0 changed · 0 added · 0 removed · 10 unchanged · 2 not captured'), r.stderr);
    assert.match(r.stderr, /could not be captured \(see above\): they are not compared, and are listed again below the totals\.\n/);
    // The escape sequence in the story's name (it would clear the screen) does not reach the terminal.
    assert.match(r.stderr, /✗ UI\/Card › Default \[2J \[light\], in your working tree: .*Content Security Policy/);
    const json: { totals: unknown; errors: { key: string; side: string; error: string }[] } = JSON.parse(r.stdout);
    assert.deepEqual(json.totals, { changed: 0, added: 0, removed: 0, unchanged: 10 });
    assert.deepEqual(
      json.errors.map((e) => [e.key, e.side]),
      [
        ['card--default__dark', 'head'],
        ['card--default__light', 'head'],
      ],
    );
  });

  it('does not fail without --fail-on-changes', () => {
    const r = ok(cli('HEAD'));
    assert.ok(r.stdout.includes('· 2 not captured'), r.stdout);
  });

  it('is not kept in the cache when it is the base that failed', () => {
    gitIn(repo)('commit', '-q', '-am', 'the card breaks');
    for (let n = 0; n < 2; n++) {
      const r = cli('HEAD', '--json');
      assert.equal(r.status, 0, r.stderr);
      assert.doesNotMatch(r.stderr, /Reusing the cached screenshots/);
      assert.match(r.stderr, /are not kept for the next run/);
      const json: { errors: { side: string }[] } = JSON.parse(r.stdout);
      assert.deepEqual(
        json.errors.map((e) => e.side),
        ['both', 'both'],
      );
    }
  });
});

describe('stopped by a signal', () => {
  const repo = path.join(tmp, 'signal-repo');
  const app = path.join(repo, 'apps', 'web');
  const isolated = path.join(tmp, 'signal-tmp'); // the CLI's os.tmpdir(), where the base checkout goes
  const slowDiff = path.join(tmp, 'slow-diff.mjs');
  const git = gitIn(repo);

  before(() => {
    fixtureRepo(repo, app);
    // Builds at once, but on the side SLOW_SIDE names it writes its pid and waits until it is stopped.
    fs.writeFileSync(
      path.join(app, 'slow-build.ts'),
      `import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
const side = process.cwd().includes('storydiff-base-') ? 'base' : 'head';
if (side === process.env.SLOW_SIDE) {
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGQUIT']) {
    process.on(signal, () => {
      fs.writeFileSync(process.env.SLOW_BUILD_PID + '.signal', signal);
      if (!process.env.STUBBORN) process.exit(1);
    });
  }
  fs.writeFileSync(process.env.SLOW_BUILD_PID, String(process.pid));
  setInterval(() => {}, 1000);
} else execFileSync(process.execPath, ['build.ts'], { stdio: 'inherit' });
`,
    );
    git('add', '-A');
    git('commit', '-q', '-m', 'a slow build');
    // The same for a checkout of the base, as of a large repository.
    const hooks = path.join(tmp, 'signal-hooks');
    fs.mkdirSync(hooks);
    fs.writeFileSync(
      path.join(hooks, 'post-checkout'),
      '#!/bin/sh\nif [ "$SLOW_SIDE" = checkout ]; then echo $$ > "$SLOW_BUILD_PID"; exec sleep 60; fi\n',
      { mode: 0o755 },
    );
    git('config', 'core.hooksPath', hooks);
    // And for the script that compares, which Node loads this before.
    fs.writeFileSync(
      slowDiff,
      `import fs from 'node:fs';
if (process.env.SLOW_SIDE === 'comparison' && /[\\\\/]diff\\.ts$/.test(process.argv[1] ?? '')) {
  fs.writeFileSync(process.env.SLOW_BUILD_PID, String(process.pid));
  await new Promise(() => setInterval(() => {}, 1000));
}
`,
    );
    fs.mkdirSync(isolated);
  });

  type Stop = {
    /** Where the run is stopped: SLOW_SIDE. */
    side: 'base' | 'head' | 'checkout' | 'comparison';
    signal: 'SIGINT' | 'SIGTERM' | 'SIGQUIT';
    code: number;
    isStubborn?: boolean;
    /** Signal the process group, as Ctrl+C in a terminal does, not storydiff alone, as `kill` does. */
    isFromTerminal?: boolean;
  };
  const stops: Record<string, Stop> = {
    'the base, on SIGINT': { side: 'base', signal: 'SIGINT', code: 130 },
    'the base, on SIGTERM': { side: 'base', signal: 'SIGTERM', code: 143 },
    'the base, on SIGQUIT (Ctrl+\\)': { side: 'base', signal: 'SIGQUIT', code: 131 },
    'the base, also when the build ignores the signal': { side: 'base', signal: 'SIGTERM', code: 143, isStubborn: true },
    'the working tree': { side: 'head', signal: 'SIGTERM', code: 143 },
    'the checkout of the base, on Ctrl+C': { side: 'checkout', signal: 'SIGINT', code: 130, isFromTerminal: true },
    'the comparison': { side: 'comparison', signal: 'SIGTERM', code: 143 },
  };
  for (const [title, { side, signal, code, isStubborn, isFromTerminal }] of Object.entries(stops)) {
    it(`stops what runs, removes the base checkout and exits ${code}: ${title}`, async () => {
      const pidFile = path.join(tmp, `slow-build-${title.replaceAll(/\W+/g, '-')}.pid`);
      const child = spawn(
        process.execPath,
        // Two commands: the shell runs the first as a process of its own, which must be stopped too.
        [path.join(root, 'src', 'cli.ts'), 'HEAD', '--build-command', 'node slow-build.ts && node --version', '--no-open', '--no-cache'],
        {
          cwd: app,
          detached: isFromTerminal, // a process group of its own, to signal
          env: {
            ...process.env,
            NODE_OPTIONS: `--disable-warning=ExperimentalWarning --import=${pathToFileURL(slowDiff).href}`,
            TMPDIR: isolated,
            SLOW_BUILD_PID: pidFile,
            SLOW_SIDE: side,
            STUBBORN: isStubborn ? '1' : '',
          },
        },
      );
      let output = '';
      child.stdout.on('data', (c: Buffer) => (output += c));
      child.stderr.on('data', (c: Buffer) => (output += c));
      const exited = new Promise<number | null>((resolve) => child.on('exit', resolve));
      let buildPid = 0;
      try {
        const deadline = Date.now() + 120_000;
        while (!fs.existsSync(pidFile) || !fs.readFileSync(pidFile, 'utf8')) {
          if (Date.now() > deadline || child.exitCode !== null) assert.fail(`the slow part never started\n${output}`);
          await new Promise((r) => setTimeout(r, 50));
        }
        const checkouts = side === 'base' || side === 'checkout' ? 1 : 0;
        assert.equal(fs.readdirSync(isolated).filter((d) => d.startsWith('storydiff-base-')).length, checkouts);
        assert.equal(git('worktree', 'list').stdout.trim().split('\n').length, 1 + checkouts);

        buildPid = Number(fs.readFileSync(pidFile, 'utf8'));
        if (isFromTerminal) process.kill(-child.pid!, signal);
        else child.kill(signal); // it must stop its build itself
        const status = await Promise.race([exited, new Promise((r) => setTimeout(() => r('still running after 30 s'), 30_000).unref())]);
        assert.equal(isRunning(buildPid), false, `what it started is still running\n${output}`);
        assert.equal(status, code, output);
        if (side === 'base' || side === 'head') {
          // Not SIGQUIT, which ends a program before it can clean up (Chromium's temporary profile).
          assert.equal(fs.readFileSync(`${pidFile}.signal`, 'utf8'), signal === 'SIGQUIT' ? 'SIGTERM' : signal);
        }
        assert.ok(output.includes(`stopped (${signal})`), output);
        assert.deepEqual(
          fs.readdirSync(isolated).filter((d) => d.startsWith('storydiff-base-')),
          [],
        );
        assert.equal(git('worktree', 'list').stdout.trim().split('\n').length, 1);
      } finally {
        // Only now, after the checks: nothing that a failed test left may outlive it.
        child.kill('SIGKILL');
        if (buildPid && isRunning(buildPid)) process.kill(buildPid, 'SIGKILL');
      }
    });
  }
});

describe('keyboard input', () => {
  it('is not there for a build: reading it ends at once', async () => {
    const repo = path.join(tmp, 'input-repo');
    fixtureRepo(repo, repo);
    // Asks a question, then fails: the rest of the run does not matter here.
    fs.writeFileSync(
      path.join(repo, 'ask.ts'),
      `setTimeout(() => { console.log('waits for an answer'); process.exit(1); }, 5000);
let answer = '';
for await (const chunk of process.stdin) answer += chunk;
console.log('answer: ' + JSON.stringify(answer));
process.exit(1);
`,
    );
    const child = spawn(process.execPath, [path.join(root, 'src', 'cli.ts'), 'HEAD', '--build-command', 'node ask.ts', '--no-open'], {
      cwd: repo,
      env: { ...process.env, NODE_OPTIONS: '--disable-warning=ExperimentalWarning' },
    });
    child.stdin.write('yes\n'); // and left open, as a terminal is
    let output = '';
    child.stdout.on('data', (c: Buffer) => (output += c));
    child.stderr.on('data', (c: Buffer) => (output += c));
    const status = await new Promise((resolve) => child.on('close', resolve));
    assert.match(output, /answer: ""/);
    assert.equal(status, 1, output);
  });
});

describe('npm package', () => {
  it('builds a runnable dist/cli.js', () =>
    withBuildLock(() => {
      ok(run('npm', ['run', 'build'], root));
      const built = fs.readFileSync(path.join(root, 'dist', 'cli.js'), 'utf8');
      assert.ok(built.startsWith('#!/usr/bin/env node'));
      assert.ok(built.includes('./lib.js') && !built.includes('./lib.ts'));
      for (const asset of ['report.html', 'viewer.css', 'viewer.js'])
        assert.ok(fs.existsSync(path.join(root, 'dist', 'viewer', asset)), asset);
      assert.ok(fs.existsSync(path.join(root, 'dist', 'review.js')), 'review.js');
      // The React Native capture, compiled from the action's sources (tsconfig.native.json).
      for (const shared of [
        'actions/react-native/scripts/capture.js',
        'packages/native-core/scripts/simulators.js',
        'packages/native-core/scripts/lib.js',
        'packages/native-core/scripts/same-screen.js',
      ]) {
        assert.ok(fs.existsSync(path.join(root, 'dist', 'native', shared)), shared);
      }
      assert.match(ok(run(process.execPath, [path.join(root, 'dist', 'cli.js'), '--help'], root)).stdout, /Usage: storydiff/);
    }));

  it('stays on 0.x.x', () => {
    const { version } = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')) as { version: string };
    assert.match(version, /^0\.\d+\.\d+/);
  });
});
