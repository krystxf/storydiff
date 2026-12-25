// The "Screenshot & diff" step of action.yml: that it builds the head and the base commit with the
// same local changes, and leaves the workspace on the head however it ends. Runs the step's own shell
// scripts in a throwaway repository, with stand-ins for capture.ts and diff.ts that note what they saw.
import assert from 'node:assert/strict';
import { type ChildProcess, spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';

import { BASE, buildStorybook, gitIn, root, tempDir } from './helpers.ts';

const tmp = tempDir('storydiff-action-checkout-');

/** The `run: |` block of a step in action.yml. */
function stepScript(name: string): string {
  const yml = fs.readFileSync(path.join(root, '..', '..', 'action.yml'), 'utf8');
  const step = yml.split(/^ {4}- /m).find((s) => s.startsWith(`name: ${name}\n`));
  assert.ok(step, `no step "${name}" in action.yml`);
  return step.slice(step.indexOf('      run: |\n') + '      run: |\n'.length).replace(/^ {8}/gm, '');
}

/** A repository with a base and a head commit that differ in all files but config.txt. */
function workspace(name: string) {
  const dir = path.join(tmp, name);
  const app = path.join(dir, 'app');
  const action = path.join(dir, 'action', 'packages', 'cli');
  fs.mkdirSync(app, { recursive: true });
  fs.mkdirSync(path.join(action, 'src'), { recursive: true });
  fs.mkdirSync(path.join(action, 'node_modules'));
  fs.mkdirSync(path.join(dir, 'runner'));
  fs.mkdirSync(path.join(dir, 'bin'));
  fs.writeFileSync(path.join(action, 'package.json'), '{ "type": "module" }');
  // Notes the commit it runs on and what the build put in the static folder.
  const stub = (script: string) =>
    `import { execSync } from 'node:child_process';
import fs from 'node:fs';
const out = process.argv[process.argv.indexOf('--out') + 1];
const commit = execSync('git log -1 --format=%s', { encoding: 'utf8' }).trim();
fs.appendFileSync(${JSON.stringify(path.join(dir, 'calls'))}, \`${script} \${out} on \${commit}: \${fs.readFileSync('static/index.json', 'utf8')}\`);
const themes = process.argv.indexOf('--themes');
if (themes > 0) fs.appendFileSync(${JSON.stringify(path.join(dir, 'themes'))}, process.argv[themes + 1] + ' ');
`;
  for (const script of ['capture', 'diff']) fs.writeFileSync(path.join(action, 'src', `${script}.ts`), stub(script));

  const script = 'capture-head-and-base.sh';
  fs.copyFileSync(path.join(root, 'src', script), path.join(action, 'src', script));

  const git = gitIn(app);
  const write = (file: string, text: string): void => fs.writeFileSync(path.join(app, file), text);
  git('init', '-q', '-b', 'main');
  write('.gitignore', 'static/\n');
  fs.mkdirSync(path.join(app, 'static'));
  write('config.txt', 'committed\n');
  for (const side of ['base', 'head']) {
    write('story.txt', `${side}\n`);
    write('generated.txt', `committed on ${side}\n`);
    git('add', '-A');
    git('commit', '-q', '-m', side);
  }
  const line = (...args: string[]): string => git(...args).stdout.trim();
  const child = (buildCommand: string, cwd: string, env: Record<string, string>) =>
    spawn('bash', ['-c', stepScript('Screenshot & diff')], {
      cwd,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: {
        ...process.env,
        PATH: `${path.join(dir, 'bin')}:${process.env.PATH}`,
        NODE_OPTIONS: '--disable-warning=ExperimentalWarning',
        ACTION_PATH: path.join(dir, 'action'),
        RUNNER_TEMP: path.join(dir, 'runner'),
        BUILD_COMMAND: buildCommand,
        STATIC_DIR: 'static',
        THEMES: '',
        BASE_SHA: line('rev-parse', 'HEAD~1'),
        ...env,
      },
    });
  return {
    app,
    git,
    line,
    write,
    calls: (): string[] => fs.readFileSync(path.join(dir, 'calls'), 'utf8').trim().split('\n'),
    /** What each capture got as `--themes`. */
    themes: (): string => fs.readFileSync(path.join(dir, 'themes'), 'utf8').trim(),
    /** The commit the workspace is on, and its changed files. */
    state: () => ({ commit: line('log', '-1', '--format=%s'), changed: line('status', '--porcelain') }),
    /** Run the step; `onStart` gets the process. */
    async run(buildCommand: string, onStart?: (step: ReturnType<typeof child>) => void, cwd = app, env = {}) {
      const step = child(buildCommand, cwd, env);
      let output = '';
      step.stdout.on('data', (c: Buffer) => (output += c.toString()));
      step.stderr.on('data', (c: Buffer) => (output += c.toString()));
      onStart?.(step);
      const status = await new Promise<number | null>((resolve) => step.on('close', resolve));
      return { status, output };
    },
  };
}

/** The files that each warning about dropped changes names. */
const dropped = (output: string): string[] =>
  [...output.matchAll(/^::warning .*dropped local changes::.* without the changes to: (.*?) *$/gm)].flatMap((m) => m[1] ?? []);

/** Calls `then` as soon as the file exists, unless the step has ended. */
function whenThere(file: string, step: ChildProcess, then: () => void): void {
  const poll = setInterval(() => {
    if (!fs.existsSync(file)) return;
    clearInterval(poll);
    then();
  }, 20);
  step.once('exit', () => clearInterval(poll));
}

/** Builds the story into the static folder. */
const BUILD = 'cp story.txt static/index.json';

describe('the Screenshot & diff step of action.yml', { concurrency: true }, () => {
  it('builds the base also when the build of the head changed a tracked file', async () => {
    const ws = workspace('dirty');
    const r = await ws.run(`${BUILD}; echo "built from $(cat story.txt)" > generated.txt`);
    assert.equal(r.status, 0, r.output);
    assert.deepEqual(ws.calls(), [
      'capture .storydiff/head on head: head',
      'capture .storydiff/base on base: base',
      'diff .storydiff/out on head: base',
    ]);
    assert.deepEqual(ws.state(), { commit: 'head', changed: '' });
    // Once for each build.
    assert.deepEqual(dropped(r.output), ['generated.txt', 'generated.txt']);
  });

  it('compares with the base that GitHub merged the pull request into, not with an older one', async () => {
    const ws = workspace('merge');
    const BASE_SHA = ws.line('rev-parse', 'HEAD~1');
    ws.git('checkout', '-q', '--detach', BASE_SHA);
    ws.write('config.txt', 'changed on main by somebody else\n');
    ws.git('commit', '-q', '-a', '-m', 'newer base');
    ws.git('merge', '-q', '-m', 'merge', 'main');
    const merge = ws.line('rev-parse', 'HEAD');
    const baseOf = async (GITHUB_SHA: string, ofEvent = BASE_SHA) => {
      const r = await ws.run(BUILD, undefined, undefined, { BASE_SHA: ofEvent, GITHUB_SHA });
      assert.equal(r.status, 0, r.output);
      return ws.calls().at(-2);
    };
    assert.equal(await baseOf(merge), 'capture .storydiff/base on newer base: base');
    // The workflow checked out something else: the base of the event stays.
    assert.equal(await baseOf(''), 'capture .storydiff/base on base: base');
    ws.git('checkout', '-q', 'main');
    assert.equal(await baseOf(merge), 'capture .storydiff/base on base: base');
    // Without a second parent, as in a shallow clone, it stays too.
    ws.git('checkout', '-q', '--detach', `${merge}^1`);
    assert.match((await baseOf(ws.line('rev-parse', 'HEAD'), merge)) ?? '', /^capture \.storydiff\/base on merge: /);
  });

  it('builds and captures from the same folder when the build command changes it', async () => {
    const ws = workspace('cd');
    const r = await ws.run('cd static && cp ../story.txt index.json');
    assert.equal(r.status, 0, r.output);
    assert.deepEqual(ws.calls(), [
      'capture .storydiff/head on head: head',
      'capture .storydiff/base on base: base',
      'diff .storydiff/out on head: base',
    ]);
  });

  it('captures light and dark when the themes input is empty', async () => {
    const ws = workspace('themes');
    const r = await ws.run(BUILD);
    assert.equal(r.status, 0, r.output);
    assert.equal(ws.themes(), 'light,dark light,dark');
  });

  it('builds both commits with what an earlier step changed in a tracked file', async () => {
    const ws = workspace('patched');
    ws.write('config.txt', 'patched\n');
    const r = await ws.run('echo "$(cat story.txt) $(cat config.txt)" > static/index.json');
    assert.equal(r.status, 0, r.output);
    assert.deepEqual(ws.calls(), [
      'capture .storydiff/head on head: head patched',
      'capture .storydiff/base on base: base patched',
      'diff .storydiff/out on head: base patched',
    ]);
    assert.deepEqual(ws.state(), { commit: 'head', changed: 'M config.txt' });
    assert.doesNotMatch(r.output, /::warning/);
  });

  it('drops only the changes that git cannot keep, and names them', async () => {
    const ws = workspace('dropped');
    ws.write('config.txt', 'patched\n');
    ws.write('generated.txt', 'patched\n');
    ws.write('new.txt', 'added, and tracked in neither commit\n');
    ws.git('add', 'new.txt', 'generated.txt');
    const r = await ws.run('echo "$(cat story.txt) $(cat config.txt)" > static/index.json');
    assert.equal(r.status, 0, r.output);
    assert.deepEqual(ws.calls(), [
      'capture .storydiff/head on head: head patched',
      'capture .storydiff/base on base: base patched',
      'diff .storydiff/out on head: base patched',
    ]);
    assert.deepEqual(ws.state(), { commit: 'head', changed: 'M config.txt\nA  new.txt' });
    assert.deepEqual(dropped(r.output), ['generated.txt']);
  });

  it('names an untracked file that is in the way of the base', async () => {
    const ws = workspace('untracked');
    ws.git('rm', '-q', '--cached', 'generated.txt');
    ws.git('commit', '-q', '--amend', '-m', 'head');
    ws.write('config.txt', 'patched\n');
    ws.write('own.txt', 'in neither commit\n');
    const r = await ws.run(BUILD);
    assert.equal(r.status, 0, r.output);
    assert.deepEqual(ws.state(), { commit: 'head', changed: 'M config.txt\n?? own.txt' });
    assert.deepEqual(dropped(r.output), ['generated.txt']);
  });

  it('drops only what is in the way: file names, renames, staged files, and from a subfolder', async () => {
    const ws = workspace('names');
    const sub = path.join(ws.app, 'sub');
    fs.mkdirSync(sub);
    ws.git('checkout', '-q', 'HEAD~1');
    for (const file of ['q*', 'qkeep', 'staged.txt', 'untracked.txt', 'old.txt', 'sub/file.txt']) ws.write(file, 'base\n');
    ws.git('add', '-A');
    ws.git('commit', '-q', '-m', 'base');
    ws.git('rm', '-q', 'staged.txt', 'untracked.txt');
    ws.git('mv', 'old.txt', 'new.txt');
    for (const file of ['q*', 'story.txt', 'generated.txt']) ws.write(file, 'head\n');
    ws.git('commit', '-q', '-a', '-m', 'head');
    for (const file of ['q*', 'qkeep', 'staged.txt', 'untracked.txt', 'new.txt']) ws.write(file, 'patched\n');
    ws.git('add', 'staged.txt');
    ws.git('mv', 'generated.txt', 'moved.txt');
    const r = await ws.run('mkdir -p static; cp ../story.txt static/index.json', undefined, sub);
    assert.equal(r.status, 0, r.output);
    assert.deepEqual(ws.state(), { commit: 'head', changed: 'A  moved.txt\n M qkeep' });
    assert.deepEqual(dropped(r.output), ['generated.txt new.txt q* staged.txt untracked.txt']);
  });

  it('works with line endings that git lists as changed right after a checkout', async () => {
    const ws = workspace('line-endings');
    ws.git('checkout', '-q', 'HEAD~1');
    // Committed without the conversion that .gitattributes asks for. A checkout writes CRLF only.
    for (const commit of ['base', 'head']) {
      fs.rmSync(path.join(ws.app, '.gitattributes'), { force: true });
      ws.write('story.txt', `${commit}\r\n`);
      ws.write('generated.txt', `${commit}\r\nmixed\n`);
      ws.git('add', '-A');
      ws.write('.gitattributes', '*.txt text eol=crlf\n');
      ws.git('add', '.gitattributes');
      ws.git('commit', '-q', '-m', commit);
    }
    const r = await ws.run(BUILD);
    assert.equal(r.status, 0, r.output);
    assert.equal(ws.calls().length, 3);
    assert.equal(ws.state().commit, 'head');
    assert.equal(fs.readFileSync(path.join(ws.app, 'generated.txt'), 'utf8'), 'head\r\nmixed\r\n');
  });

  it('leaves a submodule alone, and does not name it', async () => {
    const ws = workspace('submodule');
    const sub = path.join(ws.app, 'sub');
    fs.mkdirSync(sub);
    const git = gitIn(sub);
    git('init', '-q');
    const commit = (message: string) => git('commit', '-q', '--allow-empty', '-m', message);
    // The two commits of the workspace have different commits of the submodule, and it is on a third.
    commit('one');
    ws.git('checkout', '-q', 'HEAD~1');
    ws.git('add', 'sub');
    ws.git('commit', '-q', '-m', 'base');
    commit('two');
    for (const file of ['story.txt', 'generated.txt']) ws.write(file, 'head\n');
    ws.git('add', '-A');
    ws.git('commit', '-q', '-m', 'head');
    commit('three');
    const r = await ws.run(BUILD);
    assert.equal(r.status, 0, r.output);
    assert.deepEqual(ws.state(), { commit: 'head', changed: 'M sub' });
    assert.equal(git('log', '-1', '--format=%s').stdout.trim(), 'three');
    assert.deepEqual(dropped(r.output), []);
  });

  // What the two commits have under the name `clash`, and the untracked file that is in the way.
  for (const { base, head, untracked } of [
    { base: 'clash/file.txt', head: undefined, untracked: 'clash' },
    { base: 'clash', head: 'clash/file.txt', untracked: 'clash/own.txt' },
  ]) {
    it(`forces the checkout when git refuses it for the untracked file ${untracked}, and names what that drops`, async () => {
      const ws = workspace(`forced-${path.basename(untracked)}`);
      ws.git('checkout', '-q', 'HEAD~1');
      for (const [commit, file] of Object.entries({ base, head })) {
        fs.rmSync(path.join(ws.app, 'clash'), { recursive: true, force: true });
        if (file) {
          fs.mkdirSync(path.dirname(path.join(ws.app, file)), { recursive: true });
          ws.write(file, 'committed\n');
        }
        ws.write('story.txt', `${commit}\n`);
        ws.git('add', '-A');
        ws.git('commit', '-q', '-m', commit);
      }
      for (const file of [untracked, 'own.txt', 'config.txt']) ws.write(file, 'changed\n');
      const r = await ws.run(BUILD);
      assert.equal(r.status, 0, r.output);
      assert.deepEqual(ws.state(), { commit: 'head', changed: '?? own.txt' });
      assert.deepEqual(dropped(r.output), [`config.txt ${untracked}`]);
    });
  }

  it('names an untracked repository that a forced checkout removes, and no other', async () => {
    const ws = workspace('repositories');
    ws.git('checkout', '-q', 'HEAD~1');
    ws.write('clash', 'a file\n');
    ws.git('add', 'clash');
    ws.git('commit', '-q', '-m', 'base');
    ws.git('rm', '-q', 'clash');
    ws.write('story.txt', 'head\n');
    ws.git('commit', '-q', '-a', '-m', 'head');
    for (const name of ['clash', 'other']) {
      fs.mkdirSync(path.join(ws.app, name));
      const git = gitIn(path.join(ws.app, name));
      git('init', '-q');
      git('commit', '-q', '--allow-empty', '-m', name);
    }
    const r = await ws.run(BUILD);
    assert.equal(r.status, 0, r.output);
    assert.deepEqual(ws.state(), { commit: 'head', changed: '?? other/' });
    assert.deepEqual(dropped(r.output), ['clash/']);
  });

  it('does not say that changes were dropped when git cannot check out the base', async () => {
    const ws = workspace('locked');
    ws.write('config.txt', 'patched\n');
    ws.write('.git/index.lock', '');
    const r = await ws.run(BUILD);
    assert.notEqual(r.status, 0, r.output);
    assert.deepEqual(ws.state(), { commit: 'head', changed: 'M config.txt' });
    assert.deepEqual(dropped(r.output), []);
  });

  // With the real scripts, on the fixture Storybook: a red box that the head turns blue.
  for (const side of ['base', 'head']) {
    it(`fails when the build of the ${side} writes to another folder, and compares no earlier build`, async () => {
      const ws = workspace(`elsewhere-${side}`);
      const action = path.join(ws.app, '..', 'action', 'packages', 'cli');
      fs.cpSync(path.join(root, 'src'), path.join(action, 'src'), { recursive: true });
      fs.rmdirSync(path.join(action, 'node_modules'));
      fs.symlinkSync(path.join(root, 'node_modules'), path.join(action, 'node_modules'));
      buildStorybook(ws.app, [BASE[0]]);
      fs.cpSync(path.join(ws.app, 'storybook-static'), path.join(ws.app, 'static'), { recursive: true }); // an earlier build
      const fixture = path.join(root, '__tests__', 'fixture', 'build.ts');
      const stories = `[${JSON.stringify(BASE[0])}]`;
      const blue = stories.replace(BASE[0].color, '#0000ff');
      const build = `if grep -q head story.txt; then echo '${blue}'; else echo '${stories}'; fi > stories.json
node "${fixture}" "$(if grep -q ${side} story.txt; then echo elsewhere; else echo static; fi)"`;
      const r = await ws.run(build);
      const report = path.join(ws.app, '.storydiff', 'out', 'report.json');
      assert.ok(!fs.existsSync(report), `compared: ${fs.existsSync(report) && fs.readFileSync(report, 'utf8')}`);
      assert.equal(r.status, 1, r.output);
      const message = `The build of the ${side} wrote no index.json to static-dir (static). build-command must write there`;
      const line = r.output.split('\n').find((l) => l.startsWith('::error ') && l.includes(message));
      assert.ok(line?.endsWith(build.replaceAll('\n', '%0A')), r.output);
      assert.equal(ws.state().commit, 'head');
    });
  }

  // As a build in Docker that runs as root does: it can write to the static folder, the step cannot.
  const BUILD_AS_ROOT = `chmod u+w static; ${BUILD}; chmod a-w static`;

  it('compares the two builds when it cannot delete the earlier one', async (t) => {
    const ws = workspace('undeletable');
    t.after(() => fs.chmodSync(path.join(ws.app, 'static'), 0o755));
    const r = await ws.run(BUILD_AS_ROOT);
    assert.equal(r.status, 0, r.output);
    assert.deepEqual(ws.calls(), [
      'capture .storydiff/head on head: head',
      'capture .storydiff/base on base: base',
      'diff .storydiff/out on head: base',
    ]);
  });

  it('compares no earlier build that it cannot delete', async (t) => {
    const ws = workspace('undeletable-elsewhere');
    t.after(() => fs.chmodSync(path.join(ws.app, 'static'), 0o755));
    const r = await ws.run(`if grep -q head story.txt; then ${BUILD_AS_ROOT}; else cp story.txt elsewhere.json; fi`);
    assert.equal(r.status, 1, r.output);
    assert.match(r.output, /^::error .*The build of the base wrote no index\.json to static-dir \(static\)/m);
    assert.deepEqual(ws.calls(), ['capture .storydiff/head on head: head']);
    assert.equal(ws.state().commit, 'head');
  });

  it('goes back to the head when the build of the base fails', async () => {
    const ws = workspace('failing');
    const r = await ws.run(`${BUILD}; grep -q head story.txt`);
    assert.equal(r.status, 1, r.output);
    assert.deepEqual(ws.calls(), ['capture .storydiff/head on head: head']);
    assert.deepEqual(ws.state(), { commit: 'head', changed: '' });
  });

  it('goes back to the head when the run is cancelled during the checkout of the base', async () => {
    const ws = workspace('cancelled-checkout');
    const started = path.join(ws.app, '..', 'started');
    const cancelled = path.join(ws.app, '..', 'cancelled');
    // Git writes story.txt through this filter, after generated.txt: it holds the checkout halfway
    // until the signal is sent.
    ws.write('.git/info/attributes', 'story.txt filter=hold\n');
    ws.git('config', 'filter.hold.smudge', `touch "${started}"; until [ -e "${cancelled}" ]; do sleep 0.05; done; cat`);
    const r = await ws.run(BUILD, (step) => {
      whenThere(started, step, () => {
        step.kill('SIGTERM');
        fs.writeFileSync(cancelled, '');
      });
    });
    assert.notEqual(r.status, 0, r.output);
    assert.deepEqual(ws.calls(), ['capture .storydiff/head on head: head']);
    assert.deepEqual(ws.state(), { commit: 'head', changed: '' });
  });

  it('goes back to the head when the run is cancelled while the step lists the changed files', async () => {
    const ws = workspace('cancelled-list');
    const started = path.join(ws.app, '..', 'started');
    const cancelled = path.join(ws.app, '..', 'cancelled');
    // Stands in for git: holds the first list after the build of the base until the signal is sent.
    const git = `#!/bin/sh
case "$* $(cat generated.txt)" in *" diff "*" built")
  if [ ! -e "${started}" ]; then touch "${started}"; until [ -e "${cancelled}" ]; do sleep 0.05; done; fi
esac
PATH="${process.env.PATH}" exec git "$@"
`;
    fs.writeFileSync(path.join(ws.app, '..', 'bin', 'git'), git, { mode: 0o755 });
    const r = await ws.run(`${BUILD}; if grep -q base story.txt; then echo built > generated.txt; fi`, (step) => {
      whenThere(started, step, () => {
        step.kill('SIGTERM');
        fs.writeFileSync(cancelled, '');
      });
    });
    assert.equal(r.status, 143, r.output);
    assert.deepEqual(ws.state(), { commit: 'head', changed: '' });
    assert.deepEqual(dropped(r.output), ['generated.txt']);
  });

  it('fails when files of the base are left in the head', async () => {
    const ws = workspace('mixed');
    // Stands in for whatever goes wrong: git runs this after the checkout, and reports success.
    const hook = '#!/bin/sh\n[ "$(git log -1 --format=%s)" = base ] || echo base > story.txt\n';
    fs.mkdirSync(path.join(ws.app, '.git', 'hooks'), { recursive: true });
    fs.writeFileSync(path.join(ws.app, '.git', 'hooks', 'post-checkout'), hook, { mode: 0o755 });
    const r = await ws.run(BUILD);
    assert.notEqual(r.status, 0, r.output);
    assert.match(r.output, /^::error .*: story\.txt$/m);
    assert.deepEqual(ws.calls().length, 2, 'the diff must not run');
  });

  for (const signal of ['SIGINT', 'SIGTERM'] as const) {
    it(`stops the build and goes back to the head when the run is cancelled (${signal})`, async () => {
      const ws = workspace(`cancelled-${signal}`);
      const started = path.join(ws.app, '..', 'started');
      // The base's build is a process of its own, which writes tracked files long after the signal.
      // run() waits until nothing holds the output any more, so also for a leftover build.
      const build = path.join(ws.app, '..', 'base-build.sh');
      fs.writeFileSync(
        build,
        `touch "${started}"
sleep 30
echo late | tee config.txt generated.txt
`,
      );
      const r = await ws.run(`${BUILD}; if grep -q base story.txt; then bash "${build}"; fi`, (step) => {
        whenThere(started, step, () => step.kill(signal));
      });
      assert.notEqual(r.status, 0, r.output);
      assert.deepEqual(ws.calls(), ['capture .storydiff/head on head: head']);
      assert.deepEqual(ws.state(), { commit: 'head', changed: '' });
      assert.doesNotMatch(r.output, /late/);
    });
  }

  it('stops a build that ignores SIGTERM, also when the second signal of a cancel comes meanwhile', async () => {
    const ws = workspace('cancelled-stubborn');
    const started = path.join(ws.app, '..', 'started');
    const stopping = path.join(ws.app, '..', 'stopping');
    const build = path.join(ws.app, '..', 'base-build.sh');
    fs.writeFileSync(
      build,
      `trap 'touch "${stopping}"' TERM
touch "${started}"
for _ in {1..30}; do sleep 1; done
echo late | tee config.txt generated.txt
`,
    );
    // GitHub cancels with SIGINT to the step's shell, and SIGTERM 7.5 s later. Here the SIGTERM
    // comes as soon as the build was asked to stop, so while the step waits for it.
    const r = await ws.run(`${BUILD}; if grep -q base story.txt; then bash "${build}"; fi`, (step) => {
      whenThere(started, step, () => step.kill('SIGINT'));
      whenThere(stopping, step, () => step.kill('SIGTERM'));
    });
    assert.equal(r.status, 130, r.output);
    assert.deepEqual(ws.calls(), ['capture .storydiff/head on head: head']);
    assert.deepEqual(ws.state(), { commit: 'head', changed: '' });
    assert.doesNotMatch(r.output, /late/);
  });
});
