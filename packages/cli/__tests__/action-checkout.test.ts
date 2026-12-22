// The "Screenshot & diff" step of action.yml: that it builds the head and the base commit with the
// same local changes, and leaves the workspace on the head however it ends. Runs the step's own shell
// script in a throwaway repository, with stand-ins for capture.ts and diff.ts that note what they saw.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { gitIn, root, tempDir } from './helpers.ts';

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
  fs.writeFileSync(path.join(action, 'package.json'), '{ "type": "module" }');
  // Notes the commit it runs on and what the build put in the static folder.
  const stub = (script: string) =>
    `import { execSync } from 'node:child_process';
import fs from 'node:fs';
const out = process.argv[process.argv.indexOf('--out') + 1];
const commit = execSync('git log -1 --format=%s', { encoding: 'utf8' }).trim();
fs.appendFileSync(${JSON.stringify(path.join(dir, 'calls'))}, \`${script} \${out} on \${commit}: \${fs.readFileSync('static.txt', 'utf8')}\`);
`;
  for (const script of ['capture', 'diff']) fs.writeFileSync(path.join(action, 'src', `${script}.ts`), stub(script));

  const git = gitIn(app);
  const write = (file: string, text: string): void => fs.writeFileSync(path.join(app, file), text);
  git('init', '-q', '-b', 'main');
  write('.gitignore', 'static.txt\n');
  write('config.txt', 'committed\n');
  for (const side of ['base', 'head']) {
    write('story.txt', `${side}\n`);
    write('generated.txt', `committed on ${side}\n`);
    git('add', '-A');
    git('commit', '-q', '-m', side);
  }
  const line = (...args: string[]): string => git(...args).stdout.trim();
  const child = (buildCommand: string) =>
    spawn('bash', ['-c', stepScript('Screenshot & diff')], {
      cwd: app,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: {
        ...process.env,
        NODE_OPTIONS: '--disable-warning=ExperimentalWarning',
        ACTION_PATH: path.join(dir, 'action'),
        RUNNER_TEMP: path.join(dir, 'runner'),
        BUILD_COMMAND: buildCommand,
        STATIC_DIR: 'static',
        THEMES: 'light',
        BASE_SHA: line('rev-parse', 'HEAD~1'),
      },
    });
  return {
    app,
    write,
    calls: (): string[] => fs.readFileSync(path.join(dir, 'calls'), 'utf8').trim().split('\n'),
    /** The commit the workspace is on, and its changed files. */
    state: () => ({ commit: line('log', '-1', '--format=%s'), changed: line('status', '--porcelain') }),
    /** Run the step; `onStart` gets the process. */
    async run(buildCommand: string, onStart?: (step: ReturnType<typeof child>) => void) {
      const step = child(buildCommand);
      let output = '';
      step.stdout.on('data', (c: Buffer) => (output += c.toString()));
      step.stderr.on('data', (c: Buffer) => (output += c.toString()));
      onStart?.(step);
      const status = await new Promise<number | null>((resolve) => step.on('close', resolve));
      return { status, output };
    },
  };
}

/** Builds the story into the static folder. */
const BUILD = 'cp story.txt static.txt';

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
    assert.match(r.output, /^::warning .*dropped local changes::.* generated\.txt/m);
  });

  it('builds both commits with what an earlier step changed in a tracked file', async () => {
    const ws = workspace('patched');
    ws.write('config.txt', 'patched\n');
    const r = await ws.run('echo "$(cat story.txt) $(cat config.txt)" > static.txt');
    assert.equal(r.status, 0, r.output);
    assert.deepEqual(ws.calls(), [
      'capture .storydiff/head on head: head patched',
      'capture .storydiff/base on base: base patched',
      'diff .storydiff/out on head: base patched',
    ]);
    assert.deepEqual(ws.state(), { commit: 'head', changed: 'M config.txt' });
    assert.doesNotMatch(r.output, /::warning/);
  });

  it('says so when it has to drop what an earlier step changed', async () => {
    const ws = workspace('dropped');
    ws.write('config.txt', 'patched\n');
    ws.write('generated.txt', 'patched\n');
    const r = await ws.run(BUILD);
    assert.equal(r.status, 0, r.output);
    assert.deepEqual(ws.state(), { commit: 'head', changed: '' });
    assert.match(r.output, /^::warning .*dropped local changes::.* config\.txt generated\.txt/m);
  });

  it('goes back to the head when the build of the base fails', async () => {
    const ws = workspace('failing');
    const r = await ws.run(`${BUILD}; grep -q head story.txt`);
    assert.equal(r.status, 1, r.output);
    assert.deepEqual(ws.calls(), ['capture .storydiff/head on head: head']);
    assert.deepEqual(ws.state(), { commit: 'head', changed: '' });
  });

  it('goes back to the head when the run is cancelled', async () => {
    const ws = workspace('cancelled');
    const started = path.join(ws.app, '..', 'started');
    // GitHub cancels with SIGINT to the step's shell, and SIGTERM 7.5 s later.
    const r = await ws.run(`${BUILD}; if grep -q base story.txt; then touch "${started}"; sleep 1; fi`, (step) => {
      const poll = setInterval(() => {
        if (!fs.existsSync(started)) return;
        clearInterval(poll);
        step.kill('SIGTERM');
      }, 20);
      step.once('exit', () => clearInterval(poll));
    });
    assert.notEqual(r.status, 0, r.output);
    assert.deepEqual(ws.state(), { commit: 'head', changed: '' });
  });
});
