/* oxlint-disable typescript/no-unsafe-type-assertion */
// What a run of the CLI starts, end to end: nothing of it is left when a signal stops the run or a build
// fails, and none of it waits for an answer.

import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { pathToFileURL } from 'node:url';

import { BASE, descendants, fixtureRepo, gitIn, isRunning, root, run, tempDir, type FixtureStory } from './helpers.ts';

const tmp = tempDir('storydiff-processes-');

describe('stopped by a signal', () => {
  const repo = path.join(tmp, 'signal-repo');
  const app = path.join(repo, 'apps', 'web');
  const isolated = path.join(tmp, 'signal-tmp'); // the CLI's os.tmpdir(), where the base checkout goes
  const slowDiff = path.join(tmp, 'slow-diff.mjs');
  const template = path.join(tmp, 'signal-template'); // what git copies into a new clone, that of a submodule
  const hooks = path.join(template, 'hooks');
  const git = gitIn(repo);
  const baseCheckouts = (): string[] => fs.readdirSync(isolated).filter((d) => d.startsWith('storydiff-base-'));
  const runFolders = (): string[] => {
    const work = path.join(app, '.storydiff');
    return fs.existsSync(work) ? fs.readdirSync(work).filter((d) => d.startsWith('run-')) : [];
  };
  const worktrees = (): number => git('worktree', 'list').stdout.trim().split('\n').length;
  // Capturing the slow ones takes some seconds: long enough to be stopped.
  const slow = Array.from({ length: 12 }, (_, n) => ({ ...BASE[0], id: `slow--${n}`, name: `Slow ${n}`, polls: true }));
  const committed: FixtureStory[] = [BASE[0], ...slow];
  // A server that never answers, to download Chromium from.
  const silent = http.createServer(() => {});

  before(async () => {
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
    fs.writeFileSync(path.join(app, 'stories.json'), JSON.stringify(committed));
    const library = path.join(tmp, 'signal-library');
    fixtureRepo(library, library);
    git('-c', 'protocol.file.allow=always', 'submodule', '--quiet', 'add', library, 'library');
    git('add', '-A');
    git('commit', '-q', '-m', 'a slow build');
    // The same for a checkout of the base, as of a large repository. The hook is a child of git's,
    // and has started another process.
    fs.mkdirSync(hooks, { recursive: true });
    fs.writeFileSync(
      path.join(hooks, 'post-checkout'),
      // In the clone of a submodule .git is a folder, in the checkout of the base a file.
      '#!/bin/sh\nif [ -d .git ]; then here=submodule; else here=checkout; fi\nif [ "$SLOW_SIDE" = $here ]; then sleep 61 & echo $$ > "$SLOW_BUILD_PID"; exec sleep 60; fi\n',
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
    await new Promise<void>((resolve) => silent.listen(0, '127.0.0.1', resolve));
  });
  after(() => {
    silent.closeAllConnections();
    silent.close();
  });

  type Stop = {
    /** Where the run is stopped: SLOW_SIDE, whose slow part writes its pid. */
    side?: 'base' | 'head' | 'checkout' | 'submodule' | 'comparison';
    /** Without a side: as soon as the run has a folder of its own. */
    isAtStart?: boolean;
    /** Or once this was printed, and that many processes run (with a browser open, for screenshots). */
    when?: { printed: RegExp; processes: number };
    signal: 'SIGINT' | 'SIGTERM' | 'SIGHUP' | 'SIGQUIT';
    code: number;
    /** Whether the base is checked out then. */
    isInBase?: boolean;
    isStubborn?: boolean;
    /** Signal the process group, as Ctrl+C in a terminal does, not storydiff alone, as `kill` does. */
    isFromTerminal?: boolean;
    /** Whether the slow stories are captured too, and the stories of the working tree when they are others. */
    isCaptureSlow?: boolean;
    head?: FixtureStory[];
    /** There is no Chromium yet. */
    isDownload?: boolean;
  };
  const stops: Record<string, Stop> = {
    'the start': { isAtStart: true, signal: 'SIGTERM', code: 143 },
    'the build of the base, on SIGINT': { side: 'base', signal: 'SIGINT', code: 130, isInBase: true },
    'the build of the base, on SIGTERM': { side: 'base', signal: 'SIGTERM', code: 143, isInBase: true },
    'the build of the base, on SIGQUIT (Ctrl+\\)': { side: 'base', signal: 'SIGQUIT', code: 131, isInBase: true },
    'the build of the base, when it ignores the signal, and a second one comes': {
      side: 'base',
      signal: 'SIGINT',
      code: 130,
      isInBase: true,
      isStubborn: true,
    },
    'the build of the working tree': { side: 'head', signal: 'SIGTERM', code: 143 },
    'the checkout of the base, on Ctrl+C': { side: 'checkout', signal: 'SIGINT', code: 130, isInBase: true, isFromTerminal: true },
    'the checkout of the base, on SIGTERM': { side: 'checkout', signal: 'SIGTERM', code: 143, isInBase: true },
    'the checkout of a submodule of the base, on SIGHUP': { side: 'submodule', signal: 'SIGHUP', code: 129, isInBase: true },
    'the download of Chromium': {
      when: { printed: /Downloading Chromium/, processes: 2 },
      signal: 'SIGTERM',
      code: 143,
      isDownload: true,
    },
    'the screenshots of the working tree': {
      when: { printed: /Taking screenshots of your working tree/, processes: 4 },
      signal: 'SIGTERM',
      code: 143,
      isCaptureSlow: true,
    },
    'the screenshots of the base, on SIGQUIT': {
      when: { printed: /Taking screenshots of [0-9a-f]{7}/, processes: 4 },
      signal: 'SIGQUIT',
      code: 131,
      isInBase: true,
      isCaptureSlow: true,
      head: [BASE[0]],
    },
    'the comparison': { side: 'comparison', signal: 'SIGTERM', code: 143 },
  };
  for (const [title, stop] of Object.entries(stops)) {
    const { side, isAtStart, when, signal, code, isInBase, isStubborn, isFromTerminal, isCaptureSlow, head = committed, isDownload } = stop;
    it(`stops what runs, leaves nothing behind and exits ${code}: ${title}`, async () => {
      const pidFile = path.join(tmp, `slow-${title.replaceAll(/\W+/g, '-')}.pid`);
      fs.writeFileSync(path.join(app, 'stories.json'), JSON.stringify(head));
      // Two commands: the shell runs the first as a process of its own, which must be stopped too.
      const args = ['HEAD', '--build-command', 'node slow-build.ts && node --version', '--no-open', '--no-cache', '--no-a11y'];
      if (!isCaptureSlow) args.push('--ignore-story-names', 'Slow');
      const child = spawn(process.execPath, [path.join(root, 'src', 'cli.ts'), ...args], {
        cwd: app,
        detached: isFromTerminal, // a process group of its own, to signal
        env: {
          ...process.env,
          NODE_OPTIONS: `--disable-warning=ExperimentalWarning --import=${pathToFileURL(slowDiff).href}`,
          TMPDIR: isolated,
          SLOW_BUILD_PID: pidFile,
          SLOW_SIDE: side ?? '',
          GIT_TEMPLATE_DIR: template,
          STUBBORN: isStubborn ? '1' : '',
          ...(isDownload && {
            PLAYWRIGHT_BROWSERS_PATH: path.join(tmp, 'no-browsers'),
            PLAYWRIGHT_DOWNLOAD_HOST: `http://127.0.0.1:${(silent.address() as AddressInfo).port}`,
          }),
        },
      });
      let output = '';
      child.stdout.on('data', (c: Buffer) => (output += c));
      child.stderr.on('data', (c: Buffer) => (output += c));
      const exited = new Promise<number | null>((resolve) => child.on('exit', resolve));
      /** Whether it has come to the moment to stop it. */
      const isThere = (): boolean => {
        if (isAtStart) return runFolders().length > 0;
        if (when) return when.printed.test(output) && descendants(child.pid!).length >= when.processes;
        return fs.existsSync(pidFile) && fs.readFileSync(pidFile, 'utf8') !== '';
      };
      let started: number[] = [];
      try {
        const deadline = Date.now() + 120_000;
        while (!isThere()) {
          if (Date.now() > deadline || child.exitCode !== null) assert.fail(`it never came to that\n${output}`);
          await new Promise((r) => setTimeout(r, isAtStart ? 1 : 50));
        }
        assert.equal(baseCheckouts().length, isInBase ? 1 : 0);
        assert.equal(worktrees(), isInBase ? 2 : 1);

        started = descendants(child.pid!);
        if (side) assert.ok(started.includes(Number(fs.readFileSync(pidFile, 'utf8'))));
        if (isFromTerminal) process.kill(-child.pid!, signal);
        else child.kill(signal); // it must stop what it started itself
        if (isStubborn) {
          // As GitHub does to a cancelled run that does not end.
          while (isRunning(child.pid!) && !fs.existsSync(`${pidFile}.signal`)) await new Promise((r) => setTimeout(r, 50));
          child.kill('SIGTERM');
        }
        const status = await Promise.race([exited, new Promise((r) => setTimeout(() => r('still running after 30 s'), 30_000).unref())]);
        assert.deepEqual(started.filter(isRunning), [], `what it started is still running\n${output}`);
        assert.equal(status, code, output);
        if (side === 'base' || side === 'head') {
          // Not SIGQUIT, which ends a program before it can clean up (Chromium's temporary profile).
          assert.equal(fs.readFileSync(`${pidFile}.signal`, 'utf8'), signal === 'SIGQUIT' ? 'SIGTERM' : signal);
        }
        assert.ok(output.includes(`stopped (${signal})`), output);
        assert.deepEqual(baseCheckouts(), []);
        assert.equal(worktrees(), 1);
        assert.deepEqual(runFolders(), []);
      } finally {
        // Only now, after the checks: nothing that a failed test left may outlive it.
        for (const pid of started.length ? started : descendants(child.pid!)) if (isRunning(pid)) process.kill(pid, 'SIGKILL');
        child.kill('SIGKILL');
      }
    });
  }
});

describe('a run that cannot go on as planned', { skip: process.platform === 'win32' }, () => {
  const isolated = path.join(tmp, 'broken-tmp'); // the CLI's os.tmpdir(), where the base checkout goes
  const pidFile = path.join(tmp, 'broken.pid');
  const broken = (name: string, build: string): { repo: string; args: string[] } => {
    const repo = path.join(tmp, name);
    fixtureRepo(repo, repo);
    const script = path.join(tmp, `${name}.sh`);
    fs.writeFileSync(script, build);
    fs.mkdirSync(isolated, { recursive: true });
    fs.rmSync(pidFile, { force: true });
    const args = [
      path.join(root, 'src', 'cli.ts'),
      'HEAD',
      '--build-command',
      `sh ${script}`,
      '--themes',
      'light',
      '--no-a11y',
      '--no-open',
    ];
    return { repo, args };
  };

  it('stops what a failed build left running', () => {
    const { repo, args } = broken('failed-repo', `sleep 61 > /dev/null 2>&1 &\necho $! > ${pidFile}\nexit 1\n`);
    const r = run(process.execPath, args, repo);
    const pid = Number(fs.readFileSync(pidFile, 'utf8'));
    const isLeft = isRunning(pid);
    if (isLeft) process.kill(pid, 'SIGKILL');
    assert.equal(r.status, 1);
    assert.match(r.stderr, /storydiff: The Storybook build failed\.\n$/);
    assert.ok(!isLeft);
  });

  it('is undone to the end when a part of that fails', async () => {
    // The base has a build in it, whose place the slow one gives to a file: the earlier index.json cannot be put back.
    const { repo, args } = broken(
      'undone-repo',
      `case "$PWD" in
  *storydiff-base-*) rm -rf storybook-static; touch storybook-static; echo $$ > ${pidFile}; exec sleep 60;;
  *) node build.ts;;
esac
`,
    );
    const git = gitIn(repo);
    fs.mkdirSync(path.join(repo, 'storybook-static'));
    fs.writeFileSync(path.join(repo, 'storybook-static', 'index.json'), '{}');
    git('add', '--force', 'storybook-static');
    git('commit', '-q', '-m', 'a build');
    const child = spawn(process.execPath, args, { cwd: repo, env: { ...process.env, TMPDIR: isolated } });
    let output = '';
    child.stdout.on('data', (c: Buffer) => (output += c));
    child.stderr.on('data', (c: Buffer) => (output += c));
    const ended = new Promise<number | null>((resolve) => child.on('close', resolve));
    while (!fs.existsSync(pidFile) && child.exitCode === null) await new Promise((r) => setTimeout(r, 50));
    child.kill('SIGTERM');
    assert.equal(await ended, 143, output);
    assert.doesNotMatch(output, /\n +at /);
    assert.deepEqual(
      fs.readdirSync(isolated).filter((d) => d.startsWith('storydiff-base-')),
      [],
    );
    assert.equal(git('worktree', 'list').stdout.trim().split('\n').length, 1);
  });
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
