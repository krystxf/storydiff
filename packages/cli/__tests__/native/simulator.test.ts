/* oxlint-disable typescript/no-unsafe-type-assertion */
// The React Native flow end to end, on a real iOS simulator with a real Expo app. Opt-in, and not
// part of the required CI jobs: it needs macOS with Xcode, an iPhone simulator, and an app.
//
//   STORYDIFF_RN_APP=/path/to/expo-app pnpm --filter storydiff-cli run test:native
//
// STORYDIFF_RN_APP is the folder of an Expo app with .rnstorybook, inside a git repository, with its
// dependencies installed. STORYDIFF_RN_DEVICE names the simulator (default: the CLI's own choice).
// Without what it needs the test is skipped, and says why. When the app's .rnstorybook/preview uses
// storydiffA11y from storydiff-cli/react-native, the accessibility results are checked too; without
// it, that the run says nothing was checked.

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';

import { loadSimulators } from '../../src/native/shared.ts';
import { listDevices, resolveDevice, simulatorProblem } from '../../src/native/simulator.ts';
import { runEffect, script, tempDir } from '../helpers.ts';

const appDir = process.env.STORYDIFF_RN_APP ? path.resolve(process.env.STORYDIFF_RN_APP) : '';
const wanted = process.env.STORYDIFF_RN_DEVICE || undefined;

async function whyNot(): Promise<string | null> {
  const problem = await runEffect(simulatorProblem());
  if (problem) return problem;
  if (!appDir) return 'STORYDIFF_RN_APP is not set (the folder of an Expo app with .rnstorybook)';
  if (!fs.existsSync(path.join(appDir, '.rnstorybook'))) return `${appDir} has no .rnstorybook folder`;
  if (spawnSync('git', ['rev-parse', '--show-toplevel'], { cwd: appDir }).status !== 0) return `${appDir} is not in a git repository`;
  try {
    resolveDevice(await runEffect(listDevices()), await runEffect(loadSimulators), wanted);
  } catch (e) {
    return (e as Error).message.split('\n')[0] ?? '';
  }
  return null;
}
const skip = await whyNot();
if (skip) console.log(`Skipping the simulator test: ${skip}`);

/** The app includes storydiff's accessibility probe. */
const hasProbe = ['tsx', 'ts', 'jsx', 'js'].some((ext) => {
  const file = path.join(appDir, '.rnstorybook', `preview.${ext}`);
  return fs.existsSync(file) && fs.readFileSync(file, 'utf8').includes('storydiff-cli/react-native');
});

type Run = {
  platform: string;
  devices: { name: string; os: string; scale: number }[];
  totals: Record<'changed' | 'added' | 'removed' | 'unchanged', number>;
  report: string;
  reportJson: string;
  accessibility?: { checked: boolean; reason: string };
  a11y?: { stories: number; violations: number; new: number; issues: { rule: string; isNew: boolean; targets: string[] }[] };
};

const booted = async (): Promise<string[]> =>
  Object.values((await runEffect(listDevices())).devices)
    .flat()
    .filter((d) => d.state === 'Booted')
    .map((d) => d.udid)
    .sort();

describe('storydiff on an iOS simulator', { skip: skip ?? false }, () => {
  const out = tempDir('storydiff-rn-e2e-');
  const cli = (...args: string[]) =>
    script('cli.ts', ['HEAD', '--json', '--no-open', '--out', out, ...(wanted ? ['--device', wanted] : []), ...args], appDir);
  let before: string[] = [];

  it('captures every story for the working tree and for the base', async () => {
    before = await booted();
    const r = cli('--no-cache');
    assert.equal(r.status, 0, r.stderr);
    const json = JSON.parse(r.stdout) as Run;
    assert.equal(json.platform, 'react-native');
    for (const device of json.devices) {
      assert.match(device.os, /^iOS \d+/);
      assert.ok(device.scale >= 2);
    }
    const stories = Object.values(json.totals).reduce((a, b) => a + b, 0);
    assert.ok(stories > 0, 'no stories');
    assert.equal(json.totals.added + json.totals.removed, 0, r.stderr); // base and head list the same stories
    assert.ok(fs.existsSync(json.report));
    if (hasProbe) {
      // The app answered: results as for the web, storydiff's own rules, each element on the screenshot.
      assert.equal(json.accessibility, undefined, r.stderr);
      assert.ok(json.a11y, 'no accessibility results');
      assert.equal(json.a11y.new, 0, 'base and head are the same commit: nothing is new');
      for (const issue of json.a11y.issues) assert.match(issue.rule, /^native-/);
      const report = JSON.parse(fs.readFileSync(json.reportJson, 'utf8')) as {
        items: { a11y?: { violations: { nodes: { rect?: { x: number; y: number; width: number; height: number } }[] }[] } }[];
      };
      const rects = report.items.flatMap((i) => i.a11y?.violations.flatMap((v) => v.nodes.map((n) => n.rect)) ?? []);
      // Without a violation the check below would pass on nothing: the app must have one to box.
      assert.ok(rects.length > 0, 'no violation to check the boxes of: the app needs at least one accessibility issue');
      assert.ok(rects.every((rect) => rect && rect.width > 0 && rect.height > 0 && rect.x >= 0 && rect.y >= 0));
    } else {
      assert.deepEqual(json.accessibility?.checked, false);
      assert.match(json.accessibility.reason, /did not answer storydiff's accessibility probe/);
    }
  });

  it('reuses the base screenshots of the same commit and device', () => {
    const r = cli();
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stderr, /Reusing the cached screenshots/);
  });

  it('says that nothing was checked with --no-a11y', () => {
    const r = cli('--no-a11y');
    assert.equal(r.status, 0, r.stderr);
    const json = JSON.parse(r.stdout) as Run;
    assert.equal(json.a11y, undefined);
    assert.deepEqual(json.accessibility, { checked: false, reason: 'Accessibility checks were turned off (--no-a11y).' });
  });

  it('leaves the simulators as they were', async () => {
    assert.deepEqual(await booted(), before);
  });
});
