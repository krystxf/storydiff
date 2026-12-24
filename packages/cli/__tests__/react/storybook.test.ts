/* oxlint-disable typescript/no-unsafe-type-assertion */
// One check against a real Storybook (React + Vite), to catch Storybook changing what storydiff
// relies on: index.json, iframe.html?id=…&globals=theme:… and the #storybook-root element.
// The logic itself is covered by ../*.test.ts on a synthetic fixture.
//
//   pnpm install && pnpm test:react   (from the repository root; the fixture is a workspace member)

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';

import type { ManifestEntry, Report, ReportItem } from '../../src/report.ts';
import { readPng } from '../helpers.ts';

const fixture = import.meta.dirname;
const scripts = path.resolve(fixture, '..', '..', 'src');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'storydiff-react-'));
after(() => fs.rmSync(tmp, { recursive: true, force: true }));

function run(command: string, args: string[], env: NodeJS.ProcessEnv = {}): void {
  const r = spawnSync(command, args, {
    cwd: fixture,
    encoding: 'utf8',
    env: { ...process.env, NODE_OPTIONS: '--disable-warning=ExperimentalWarning', ...env },
  });
  assert.equal(r.status, 0, `${command} ${args.join(' ')} exited ${r.status}\n${r.stdout}\n${r.stderr}`);
}

/** Whether the image has a pixel of exactly this color. */
function hasColor(file: string, [r, g, b]: [number, number, number]): boolean {
  const { data } = readPng(file);
  for (let i = 0; i < data.length; i += 4) {
    if (data[i] === r && data[i + 1] === g && data[i + 2] === b) return true;
  }
  return false;
}
const cornerOf = (file: string): number[] => [...readPng(file).data.subarray(0, 3)];

describe('a real React Storybook', () => {
  const shots = (side: string): string => path.join(tmp, `shots-${side}`);
  let report: Report;
  const item = (id: string, theme: string): ReportItem => {
    const found = report.items.find((i) => i.id === id && i.theme === theme);
    assert.ok(found, `${id} [${theme}] is missing from the report`);
    return found;
  };

  before(() => {
    assert.ok(fs.existsSync(path.join(fixture, 'node_modules')), 'Install the fixture first: pnpm install at the repository root');
    // "head" is the same Storybook with the primary button restyled (see src/Button.tsx).
    for (const side of ['base', 'head']) {
      const out = path.join(tmp, `static-${side}`);
      run('npx', ['storybook', 'build', '--output-dir', out], { STORYBOOK_VARIANT: side });
      run(process.execPath, [path.join(scripts, 'capture.ts'), '--static', out, '--out', shots(side), '--themes', 'light,dark']);
    }
    run(process.execPath, [
      path.join(scripts, 'diff.ts'),
      '--base',
      shots('base'),
      '--head',
      shots('head'),
      '--out',
      path.join(tmp, 'out'),
    ]);
    report = JSON.parse(fs.readFileSync(path.join(tmp, 'out', 'report.json'), 'utf8')) as Report;
  });

  it('finds the stories in index.json and skips "All Variants"', () => {
    const manifest = JSON.parse(fs.readFileSync(path.join(shots('base'), 'manifest.json'), 'utf8')) as ManifestEntry[];
    assert.deepEqual(manifest.map((m) => `${m.title} › ${m.name} [${m.theme}]`).sort(), [
      'UI/Button › Primary [dark]',
      'UI/Button › Primary [light]',
      'UI/Button › Secondary [dark]',
      'UI/Button › Secondary [light]',
      'UI/Card › Default [dark]',
      'UI/Card › Default [light]',
    ]);
    assert.ok(manifest.every((m) => m.file && !m.error));
  });

  it('screenshots the rendered component, not an empty root', () => {
    const file = path.join(shots('base'), 'ui-button--primary__light.png');
    assert.ok(hasColor(file, [0x7c, 0x3a, 0xed]), 'the purple button is not in the screenshot');
    const { width, height } = readPng(file);
    assert.ok(width > 2 * 1000 && width <= 2 * 1280, `unexpected width ${width}`); // the page, minus Storybook's padding
    assert.ok(height > 2 * 48 && height < 2 * 200, `unexpected height ${height}`); // padding + one button
  });

  it('switches the theme through the theme global', () => {
    assert.deepEqual(cornerOf(path.join(shots('base'), 'ui-card--default__light.png')), [0xff, 0xff, 0xff]);
    assert.deepEqual(cornerOf(path.join(shots('base'), 'ui-card--default__dark.png')), [0x11, 0x11, 0x11]);
  });

  it('reports the restyled button and nothing else', () => {
    assert.deepEqual(report.totals, { changed: 2, added: 0, removed: 0, unchanged: 4 });
    for (const theme of ['light', 'dark']) {
      const primary = item('ui-button--primary', theme);
      assert.equal(primary.status, 'changed');
      assert.equal(primary.sizeChanged, true); // the padding grew
      assert.ok(
        hasColor(path.join(tmp, 'out', primary.images!.after!), [0x16, 0xa3, 0x4a]),
        'the green button is not in the "after" image',
      );
    }
  });

  it('renders untouched components identically in both builds', () => {
    for (const id of ['ui-button--secondary', 'ui-card--default']) {
      for (const theme of ['light', 'dark']) {
        assert.equal(item(id, theme).status, 'unchanged');
        assert.equal(item(id, theme).diffPixels, 0, `${id} [${theme}] is not stable between two builds`);
      }
    }
  });
});
