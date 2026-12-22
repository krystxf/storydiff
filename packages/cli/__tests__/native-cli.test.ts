// The CLI on React Native stories from end to end, against a fake Expo app on a fake simulator
// (fixture/fake-expo.ts): what is left of a run that fails or is stopped. No Xcode needed, but
// macOS: the CLI refuses to run anywhere else.

import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';

import { PNG } from 'pngjs';

import { isRunning } from '../src/lib.ts';
import { gitIn, root, tempDir } from './helpers.ts';

const tmp = tempDir('storydiff-native-cli-');
const fakeExpo = path.join(import.meta.dirname, 'fixture', 'fake-expo.ts');
const UDID = '1249E8C3-414F-430F-9FC7-F221E874C922';

let runs = 0;
/** An Expo app in a repository of its own, and a simulator with the right Expo Go that shows its two stories. */
function expoApp() {
  const dir = path.join(tmp, `run-${++runs}`);
  const [bin, state, app, expoGo] = ['bin', 'state', 'app', 'Expo Go.app'].map((name) => path.join(dir, name));
  for (const folder of [bin, path.join(state, 'frames'), path.join(app, '.rnstorybook'), path.join(app, 'node_modules', 'expo'), expoGo])
    fs.mkdirSync(folder, { recursive: true });

  const stories = ['Small', 'Large'].map((name) => ({ id: `avatar--${name.toLowerCase()}`, title: 'Avatar', name }));
  fs.writeFileSync(path.join(state, 'scenario.json'), JSON.stringify({ crash: 'never', stories }));
  ['home', ...stories.map((s) => `${s.id}__light`)].forEach((frame, shade) => {
    const image = new PNG({ width: 4, height: 8 });
    for (let i = 0; i < image.data.length; i += 4) image.data.set([shade * 60, 200, 200, 255], i);
    fs.writeFileSync(path.join(state, 'frames', `${frame}.png`), PNG.sync.write(image));
  });
  const device = { udid: UDID, name: 'iPhone 18 Pro Max', state: 'Booted', isAvailable: true };
  fs.writeFileSync(
    path.join(dir, 'devices.json'),
    JSON.stringify({ devices: { 'com.apple.CoreSimulator.SimRuntime.iOS-27-2': [device] } }),
  );
  fs.writeFileSync(
    path.join(expoGo, 'Info.plist'),
    '<?xml version="1.0" encoding="UTF-8"?><plist version="1.0"><dict><key>CFBundleShortVersionString</key><string>58.0.9</string></dict></plist>',
  );
  fs.writeFileSync(
    path.join(bin, 'xcrun'),
    `#!/bin/sh
case "$2 $3" in
  "list devices") exec cat "${dir}/devices.json" ;;
  "get_app_container "*) echo "${expoGo}" ;;
  *) exec "${process.execPath}" "${fakeExpo}" xcrun "$@" ;;
esac
`,
    { mode: 0o755 },
  );

  fs.writeFileSync(path.join(app, '.rnstorybook', 'main.ts'), 'export default {};\n');
  fs.writeFileSync(path.join(app, 'node_modules', 'expo', 'package.json'), '{ "name": "expo", "version": "58.1.3" }');
  fs.writeFileSync(path.join(app, '.gitignore'), 'node_modules/\n.storydiff/\n');
  const git = gitIn(app);
  git('init', '-q', '-b', 'main');
  git('add', '-A');
  git('commit', '-q', '-m', 'base');

  const start = (...args: string[]) => {
    const cli = [path.join(root, 'src', 'cli.ts'), 'HEAD', '--platform', 'react-native', '--themes', 'light', '--no-a11y', '--no-open'];
    const child = spawn(process.execPath, [...cli, ...args], {
      cwd: app,
      env: {
        ...process.env,
        NODE_OPTIONS: '--disable-warning=ExperimentalWarning',
        PATH: `${bin}${path.delimiter}${process.env.PATH}`,
        HOME: dir, // no crash logs of a real Expo Go
        TMPDIR: dir, // the simulator's lock, and the base checkout
        STORYDIFF_STATE_DIR: path.join(dir, 'approvals'),
        FAKE_EXPO_STATE: state,
        STORYDIFF_CHANGE_TIMEOUT_MS: '600',
      },
    });
    let output = '';
    child.stdout.on('data', (c: Buffer) => (output += c));
    child.stderr.on('data', (c: Buffer) => (output += c));
    const exited = new Promise<number | null>((resolve) => child.on('exit', resolve));
    return { child, exited, output: () => output };
  };
  return { app, state, git, start };
}

describe('storydiff on React Native stories', { skip: process.platform !== 'darwin' && 'needs macOS' }, () => {
  it("keeps Metro's log of a review whose capture failed: the error names it", async () => {
    const { app, start } = expoApp();
    const cli = start('--review', '--start-command', 'echo no such bundle; exit 3');
    assert.equal(await cli.exited, 1, cli.output());
    const log = /Metro's output is in (.*metro\.log)/.exec(cli.output())?.[1];
    assert.ok(log && log.startsWith(path.join(fs.realpathSync(app), '.storydiff', 'reviews')), cli.output());
    assert.match(fs.readFileSync(log, 'utf8'), /no such bundle/);
  });

  /** Runs a command that says its process id in `file`, as a shell line. */
  const noting = (file: string, command: string): string => `echo $$ > "${file}"; exec ${command}`;
  const pidIn = async (file: string, cli: { child: ChildProcess; output(): string }): Promise<number> => {
    const deadline = Date.now() + 90_000;
    while (!fs.existsSync(file) || !fs.readFileSync(file, 'utf8').trim()) {
      if (Date.now() > deadline || cli.child.exitCode !== null) {
        cli.child.kill('SIGKILL');
        assert.fail(`${path.basename(file)} never came\n${cli.output()}`);
      }
      await new Promise((r) => setTimeout(r, 50));
    }
    return Number(fs.readFileSync(file, 'utf8'));
  };
  const APP = `"${process.execPath}" "${fakeExpo}" app`;

  it('stops the install of the base dependencies on SIGTERM, and exits 143', async () => {
    const { state, git, start } = expoApp();
    const file = path.join(state, 'install.pid');
    const cli = start('--start-command', APP, '--base-install', noting(file, 'sleep 60'));
    const pid = await pidIn(file, cli);
    cli.child.kill('SIGTERM');
    assert.equal(await cli.exited, 143, cli.output());
    const isLeft = isRunning(pid);
    if (isLeft) process.kill(pid, 'SIGKILL');
    assert.equal(isLeft, false, 'the install is still running');
    assert.equal(git('worktree', 'list').stdout.trim().split('\n').length, 1);
  });

  it('gives the capture time to stop Metro on SIGTERM', async () => {
    const { state, start } = expoApp();
    const file = path.join(state, 'metro.pid');
    const slow = path.join(state, 'slow-metro.sh');
    // Metro takes longer to end than a build is given.
    fs.writeFileSync(
      slow,
      `trap 'sleep 6; echo done > "${state}/metro.done"; exit 0' TERM\necho $$ > "${file}"\nwhile :; do sleep 0.1; done\n`,
    );
    const cli = start('--start-command', `exec sh "${slow}"`);
    const pid = await pidIn(file, cli);
    cli.child.kill('SIGTERM');
    assert.equal(await cli.exited, 143, cli.output());
    assert.equal(fs.existsSync(path.join(state, 'metro.done')), true, 'Metro ended by itself');
    assert.equal(isRunning(pid), false);
  });
});
