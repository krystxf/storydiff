// The React Native flow end to end, on a real iOS simulator with a real Expo app. Opt-in, and not
// part of the required CI jobs: it needs macOS with Xcode, an iPhone simulator, and an app.
//
//   STORYDIFF_RN_APP=/path/to/expo-app npm run test:native -w storydiff-cli
//
// STORYDIFF_RN_APP is the folder of an Expo app with .rnstorybook, inside a git repository, with its
// dependencies installed. STORYDIFF_RN_DEVICE names the simulator (default: the CLI's own choice).
// Without what it needs the test is skipped, and says why.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { describe, it } from 'node:test';
import { loadSimulators } from '../../src/native/shared.ts';
import { listDevices, resolveDevice, simulatorProblem } from '../../src/native/simulator.ts';
import { script, tempDir } from '../helpers.ts';

const appDir = process.env.STORYDIFF_RN_APP ? path.resolve(process.env.STORYDIFF_RN_APP) : '';
const wanted = process.env.STORYDIFF_RN_DEVICE || undefined;

async function whyNot(): Promise<string | null> {
  const problem = simulatorProblem();
  if (problem) return problem;
  if (!appDir) return 'STORYDIFF_RN_APP is not set (the folder of an Expo app with .rnstorybook)';
  if (!fs.existsSync(path.join(appDir, '.rnstorybook'))) return `${appDir} has no .rnstorybook folder`;
  if (spawnSync('git', ['rev-parse', '--show-toplevel'], { cwd: appDir }).status !== 0) return `${appDir} is not in a git repository`;
  try {
    resolveDevice(listDevices(), await loadSimulators(), wanted);
  } catch (e) {
    return (e as Error).message.split('\n')[0];
  }
  return null;
}
const skip = await whyNot();
if (skip) console.log(`Skipping the simulator test: ${skip}`);

const booted = (): string[] =>
  Object.values(listDevices().devices).flat().filter((d) => d.state === 'Booted').map((d) => d.udid).sort();

describe('storydiff on an iOS simulator', { skip: skip ?? false }, () => {
  const out = tempDir('storydiff-rn-e2e-');
  const cli = (...args: string[]) => script('cli.ts', ['HEAD', '--json', '--no-open', '--out', out, ...(wanted ? ['--device', wanted] : []), ...args], appDir);
  let before: string[] = [];

  it('captures every story for the working tree and for the base', () => {
    before = booted();
    const r = cli('--no-cache');
    assert.equal(r.status, 0, r.stderr);
    const json = JSON.parse(r.stdout) as { platform: string; device: { name: string; os: string; scale: number }; totals: Record<string, number>; report: string; accessibility?: { checked: boolean } };
    assert.equal(json.platform, 'react-native');
    assert.match(json.device.os, /^iOS \d+/);
    assert.ok(json.device.scale >= 2);
    const stories = Object.values(json.totals).reduce((a, b) => a + b, 0);
    assert.ok(stories > 0, 'no stories');
    assert.equal(json.totals.added + json.totals.removed, 0, r.stderr); // base and head list the same stories
    assert.deepEqual(json.accessibility?.checked, false);
    assert.ok(fs.existsSync(json.report));
  });

  it('reuses the base screenshots of the same commit and device', () => {
    const r = cli();
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stderr, /Reusing the cached screenshots/);
  });

  it('leaves the simulators as they were', () => {
    assert.deepEqual(booted(), before);
  });
});
