// How much of the page capture.ts takes for a story: its root, and what it draws outside of that.
//
//   pnpm --filter storydiff-cli test
//   (needs Chromium: cd packages/cli && pnpm exec playwright install chromium)

import assert from 'node:assert/strict';
import path from 'node:path';
import { describe, it } from 'node:test';

import type { Report } from '../src/report.ts';
import { buildStorybook, ok, readJson, readPng, reportOf, script, tempDir, type FixtureStory } from './helpers.ts';

const tmp = tempDir('storydiff-capture-area-');

describe('a story that renders outside its root', () => {
  const dir = path.join(tmp, 'portal');
  // A box in the root, and a dialog portalled to the body below it; the head recolors the dialog only.
  const story: FixtureStory = { id: 'dialog--open', title: 'UI/Dialog', name: 'Open', width: 100, height: 20, color: '#ff0000' };
  const plain: FixtureStory = { id: 'box--plain', title: 'UI/Box', name: 'Plain', width: 100, height: 20, color: '#00ff00' };
  const live: FixtureStory = { ...plain, id: 'box--live', name: 'Live' };
  const clips: FixtureStory = { ...story, id: 'dialog--clips', name: 'Clips', portalClips: 'fixed' };
  const popover: FixtureStory = { ...story, id: 'dialog--popover', name: 'Popover', portalClips: 'absolute' };
  const shots = (side: string): string => path.join(dir, `shots-${side}`);
  let report: Report;

  it('is captured with what it portalled, in the screenshot and the snapshot', () => {
    for (const [side, portal] of [
      ['base', '#0000ff'],
      ['head', '#ffaa00'],
    ] as const) {
      buildStorybook(path.join(dir, side), [
        { ...story, portal },
        { ...clips, portal },
        { ...popover, portal },
        plain,
        { ...live, liveRegion: side === 'head' },
      ]);
      ok(
        script(
          'capture.ts',
          ['--static', path.join(dir, side, 'storybook-static'), '--out', shots(side), '--themes', 'light', '--no-a11y'],
          dir,
        ),
      );
    }
    const png = readPng(path.join(shots('base'), 'dialog--open__light.png'));
    // From the top of the root to the bottom of the dialog (60 + 40px), at 2x; as wide as the root.
    assert.deepEqual([png.width, png.height], [1280 * 2, 100 * 2]);
    const at = (x: number, y: number): number[] => [...png.data.subarray((png.width * y + x) * 4, (png.width * y + x) * 4 + 3)];
    assert.deepEqual(at(0, 0), [255, 0, 0]); // the box in the root
    assert.deepEqual(at(2 * 320, 2 * 80), [0, 0, 255]); // the dialog
    const snapshot = readJson<{ html: string; w: number; h: number }>(path.join(shots('base'), 'dialog--open__light.snapshot.json'));
    assert.match(snapshot.html, /^<div id="storybook-root">.*<\/div><div><div style="position: ?fixed;[^"]*rgb\(0, 0, 255\)/s);
    assert.deepEqual([snapshot.w, snapshot.h], [1280, 100]);

    const out = path.join(dir, 'out');
    ok(script('diff.ts', ['--base', shots('base'), '--head', shots('head'), '--out', out], dir));
    report = reportOf(out);
  });

  it('is changed when only what it portalled changed', () => {
    const dialog = report.items.find((i) => i.id === 'dialog--open')!;
    assert.equal(dialog.status, 'changed');
    assert.equal(dialog.diffPixels, 80 * 40 * 4);
  });

  it('is captured whole when a 1×1 px container does not cut off the fixed or absolute box in it', () => {
    for (const { id } of [clips, popover]) {
      const png = readPng(path.join(shots('base'), `${id}__light.png`));
      assert.deepEqual([png.width, png.height], [1280 * 2, 100 * 2], id);
      assert.equal(report.items.find((i) => i.id === id)!.diffPixels, 80 * 40 * 4, id);
    }
  });

  it('leaves a story without a portal captured as before: its root alone', () => {
    const png = readPng(path.join(shots('base'), 'box--plain__light.png'));
    assert.deepEqual([png.width, png.height], [1280 * 2, 20 * 2]);
    assert.equal(report.items.find((i) => i.id === 'box--plain')!.status, 'unchanged');
  });

  it('takes no notice of a live region for screen readers, which nobody sees', () => {
    const png = readPng(path.join(shots('head'), 'box--live__light.png'));
    assert.deepEqual([png.width, png.height], [1280 * 2, 20 * 2]);
    assert.equal(report.items.find((i) => i.id === 'box--live')!.status, 'unchanged');
  });
});

describe('a story that draws outside the box of its root', () => {
  const RED = 'background:#f00;width:80px;height:80px;';
  // A 100x20 box in the root (which is as wide as the page), and the size of the screenshot in CSS pixels.
  const TIP = 'content:"";background:#f00;width:80px;height:80px;position:absolute;';
  const CASES: Record<
    string,
    { child?: string; around?: string; after?: string; portal?: string; size: [number, number]; at?: [number, number] }
  > = {
    'an absolute child': { child: `${RED}position:absolute;top:100px;left:100px`, size: [1280, 180], at: [140, 140] },
    'a fixed child': { child: `${RED}position:fixed;top:300px;left:0`, size: [1280, 380], at: [40, 340] },
    'a child wider than the page': { child: `${RED}width:1500px;height:10px`, size: [1500, 20], at: [1490, 5] },
    'a child that something hides': { child: `${RED}margin-top:40px`, around: 'overflow:hidden;height:20px', size: [1280, 20] },
    'an absolute child that its parent does not hide': {
      child: `${RED}position:absolute;top:60px`,
      around: 'overflow:hidden;height:20px',
      size: [1280, 140],
      at: [40, 100],
    },
    'a child above the page': { child: `${RED}position:absolute;top:-200px`, size: [1280, 20] },
    'a transparent child': { child: `${RED}opacity:0;position:absolute;top:60px`, size: [1280, 20] },
    'an empty layer over the page': { child: 'position:fixed;inset:0', size: [1280, 20] },
    'a clipped child': {
      child: `${RED}position:absolute;top:60px;clip-path:inset(0 round 8px)`,
      size: [1280, 140],
      at: [40, 100],
    },
    'a child clipped to a part': {
      child: `${RED}position:absolute;top:60px;clip-path:polygon(0 0, 100% 0, 50% 50%)`,
      size: [1280, 100],
      at: [40, 70],
    },
    'a child clipped to a circle': { child: `${RED}position:absolute;top:60px;clip-path:circle(50%)`, size: [1280, 140], at: [40, 100] },
    'a child clipped to nothing': { child: `${RED}position:absolute;top:60px;clip-path:inset(50%)`, size: [1280, 20] },
    'a tooltip made with after': { child: 'position:relative;height:20px', after: `${TIP}top:60px`, size: [1280, 140], at: [40, 100] },
    'an after that is moved': {
      child: 'position:absolute;left:100px;width:20px;height:20px',
      after: `${TIP}top:100%;left:50%;transform:translate(-50%, 20px)`,
      size: [1280, 120],
      at: [75, 100],
    },
    'an after in the flow': {
      child: 'position:absolute;top:60px',
      after: `${TIP}position:static;display:block`,
      size: [1280, 140],
      at: [40, 100],
    },
    'an after that its element hides': {
      child: 'position:relative;height:20px;overflow:hidden',
      after: `${TIP}top:60px`,
      size: [1280, 20],
    },
    'an after of a portal': { portal: '#0000ff', after: `${TIP}top:60px`, size: [1280, 200], at: [340, 160] },
    'an after that draws nothing': { child: 'position:relative;height:20px', after: `${TIP}top:60px;background:none`, size: [1280, 20] },
    'a live region': {
      child: 'position:absolute;top:60px;width:1px;height:1px;overflow:hidden',
      after: 'content:"Saved";background:#f00;display:block;width:80px;height:80px',
      size: [1280, 20],
    },
    'text for screen readers': { child: `${RED}position:absolute;top:60px;clip:rect(0,0,0,0)`, size: [1280, 20] },
  };
  const id = (name: string): string => `${name.replaceAll(' ', '-')}--story`;

  it('is captured with that, and with nothing that cannot be seen', () => {
    const dir = path.join(tmp, 'outside');
    const box = { title: 'Outside', width: 100, height: 20, color: '#0000ff' };
    buildStorybook(
      dir,
      Object.entries(CASES).map(([name, { child, around, portal, after: pseudo }]) => ({
        ...box,
        id: id(name),
        name,
        child,
        around,
        portal,
        after: pseudo,
      })),
    );
    const shots = path.join(dir, 'shots');
    ok(script('capture.ts', ['--static', path.join(dir, 'storybook-static'), '--out', shots, '--themes', 'light', '--no-a11y'], dir));
    for (const [name, { size, at }] of Object.entries(CASES)) {
      const png = readPng(path.join(shots, `${id(name)}__light.png`));
      assert.deepEqual([png.width / 2, png.height / 2], size, name);
      const snapshot = readJson<{ w: number; h: number }>(path.join(shots, `${id(name)}__light.snapshot.json`));
      assert.deepEqual([snapshot.w, snapshot.h], size, name);
      if (!at) continue;
      const first = (png.width * at[1] * 2 + at[0] * 2) * 4;
      assert.deepEqual([...png.data.subarray(first, first + 3)], [255, 0, 0], name);
    }
  });
});

describe('a story with elements that the document of an iframe made', () => {
  it('has their drawing and their value in the snapshot', () => {
    const dir = path.join(tmp, 'adopts');
    const story: FixtureStory = {
      id: 'box--adopts',
      title: 'UI/Box',
      name: 'Adopts',
      width: 400,
      height: 200,
      color: '#ff0000',
      adopts: true,
    };
    buildStorybook(dir, [story]);
    const out = path.join(dir, 'shots');
    const args = ['--static', path.join(dir, 'storybook-static'), '--out', out, '--themes', 'light', '--no-a11y'];
    ok(script('capture.ts', args, dir));
    const { html } = readJson<{ html: string }>(path.join(out, 'box--adopts__light.snapshot.json'));
    assert.match(html, /<img src="data:image\/png/);
    assert.match(html, /<input [^>]*value="typed"/);
  });
});
