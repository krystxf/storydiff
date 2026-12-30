// That a picture depends on the story alone: not on the ones that capture.ts takes before it, the date or chance.
//
//   pnpm --filter storydiff-cli test
//   (needs Chromium: cd packages/cli && pnpm exec playwright install chromium)

import assert from 'node:assert/strict';
import path from 'node:path';
import { describe, it } from 'node:test';

import { buildStorybook, corner, manifestOf, ok, readJson, readPng, script, tempDir } from './helpers.ts';

const tmp = tempDir('storydiff-capture-isolation-');

describe('a story that saves something in the browser', () => {
  it('does not change the ones after it', () => {
    const dir = path.join(tmp, 'saves');
    const box = { title: 'Box', width: 100, height: 20, color: '#ff0000', saves: true };
    buildStorybook(dir, [
      { ...box, id: 'saves--one', name: 'One' },
      { ...box, id: 'saves--two', name: 'Two' },
    ]);
    const shots = path.join(dir, 'shots');
    ok(script('capture.ts', ['--static', path.join(dir, 'storybook-static'), '--out', shots, '--no-a11y', '--concurrency', '1'], dir));
    for (const { id, file } of manifestOf(shots)) assert.deepEqual(corner(path.join(shots, file ?? '')), [255, 0, 0], id);
  });
});

describe('a story that shows the date and something random', () => {
  it('is the same in every capture, whatever the time zone of the machine', () => {
    const dir = path.join(tmp, 'drifts');
    const box = { title: 'Box', width: 100, height: 20, color: '#ff0000', drifts: true };
    buildStorybook(dir, [
      { ...box, id: 'drifts--one', name: 'One' },
      { ...box, id: 'drifts--two', name: 'Two' },
    ]);
    const shots = path.join(dir, 'shots');
    const args = ['--static', path.join(dir, 'storybook-static'), '--out', shots, '--no-a11y'];
    ok(script('capture.ts', args, dir, { TZ: 'America/New_York' }));
    const [one, two] = ['one', 'two'].map((name) => path.join(shots, `drifts--${name}__light.png`));
    assert.ok(one && two);
    assert.deepEqual(corner(one), [255, 0, 0]);
    assert.ok(readPng(one).data.equals(readPng(two).data));
  });
});

describe('a story with an SVG that moves by itself', () => {
  it('is captured without the animation, and stands still in the snapshot too', () => {
    const dir = path.join(tmp, 'svg');
    const box = { title: 'SVG', width: 100, height: 20, color: '#ff0000' };
    // Red, and blue for as long as it is animated.
    const animate = '<animate attributeName="fill" values="#00f" dur="1s" repeatCount="indefinite"/>';
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20"><rect width="20" height="20" fill="#f00">${animate}</rect></svg>`;
    buildStorybook(dir, [
      { ...box, id: 'svg--inline', name: 'Inline', html: svg },
      { ...box, id: 'svg--image', name: 'Image', image: `data:image/svg+xml,${encodeURIComponent(svg)}` },
      // The browser setting that stops it takes the place of Playwright's, which give a page a mouse where there is none (CI).
      {
        ...box,
        id: 'svg--mouse',
        name: 'Mouse',
        html: '<style>@media (hover: none), (pointer: none) { div { background: #00f !important } }</style>',
      },
    ]);
    const shots = path.join(dir, 'shots');
    ok(script('capture.ts', ['--static', path.join(dir, 'storybook-static'), '--out', shots, '--no-a11y'], dir));
    for (const { id, file } of manifestOf(shots)) assert.deepEqual(corner(path.join(shots, file ?? '')), [255, 0, 0], id);
    const { html } = readJson<{ html: string }>(path.join(shots, 'svg--inline__light.snapshot.json'));
    assert.match(html, /<rect [^>]*><\/rect>/);
  });
});

describe('a story that sets a border with a variable, and one side of it apart', () => {
  it('has the whole border in its snapshot, also around a canvas', () => {
    const dir = path.join(tmp, 'border');
    const set = "Object.assign(this.previousElementSibling.style, { border: '6px solid var(--line)', borderTopColor: 'red' })";
    const element = (tag: string) => `<div><${tag}></${tag}><img src="data:," onerror="${set}"></div>`;
    const font = 'font: 16px/1.5 var(--f)'; // has all its parts, and gives the 1.5 to the children
    const html = `<div style="--line: #00f; --f: serif">${element('p')}${element('canvas')}<p style="${font}"></p></div>`;
    buildStorybook(dir, [{ id: 'border--one', title: 'Border', name: 'One', width: 100, height: 20, color: '#ff0000', html }]);
    const shots = path.join(dir, 'shots');
    ok(script('capture.ts', ['--static', path.join(dir, 'storybook-static'), '--out', shots, '--no-a11y'], dir));
    const snapshot = readJson<{ html: string }>(path.join(shots, 'border--one__light.snapshot.json'));
    assert.equal(snapshot.html.match(/border-color: red rgb\(0, 0, 255\) rgb\(0, 0, 255\);[^"]*border-width: 6px;/g)?.length, 2);
    assert.ok(snapshot.html.includes(`<p style="${font}">`), snapshot.html);
  });
});

describe('a story with a canvas in a border', () => {
  it('has it in the same size in its snapshot', () => {
    const dir = path.join(tmp, 'canvas');
    const html = '<canvas width="50" height="20" style="box-sizing: border-box; border: 6px solid red"></canvas>';
    buildStorybook(dir, [{ id: 'canvas--one', title: 'Canvas', name: 'One', width: 100, height: 40, color: '#ff0000', html }]);
    const shots = path.join(dir, 'shots');
    ok(script('capture.ts', ['--static', path.join(dir, 'storybook-static'), '--out', shots, '--no-a11y'], dir));
    const snapshot = readJson<{ html: string }>(path.join(shots, 'canvas--one__light.snapshot.json'));
    assert.match(snapshot.html, /<img [^>]*style="[^"]*width: 62px; height: 32px;"/); // with the border, which is part of it
  });
});

describe('a story with an SVG that draws itself in', () => {
  it('is captured as it is in the end, and so is its snapshot', () => {
    const dir = path.join(tmp, 'svg-end');
    const rect = (attrs: string, animation = '') => `<rect width="20" height="20" ${attrs}>${animation}</rect>`;
    const toRed = '<animate fill="freeze" attributeName="fill" begin="0.3s" dur="0.2s" values="#00f;#f00"/>';
    const move = '<animateTransform fill="freeze" attributeName="transform" type="translate" dur="0.2s" values="20 0;0 0"/>';
    const grow = '<animateTransform fill="freeze" attributeName="transform" type="scale" dur="0.2s" values="0;1"/>';
    const turn = '<animateTransform fill="freeze" additive="sum" attributeName="transform" type="rotate" dur="0.2s" values="0;360"/>';
    // Red in the end. Blue is the start, or what comes only with a click.
    const drawings = {
      attribute: rect('fill="#00f"', toRed),
      set: rect('fill="#00f"', '<set attributeName="fill" begin="0.2s" to="#f00"/>'),
      style: rect('style="fill:#00f"', toRed),
      transform: rect('fill="#00f"') + rect('fill="#f00" transform="translate(20)"', move),
      // The CSS goes before the attribute that is animated.
      css: rect('fill="#00f"') + rect('fill="#f00" x="20" style="transform:translate(-20px)"', grow),
      // One more turn of what is already moved: the turn alone would leave it elsewhere.
      sum: rect('fill="#f00" x="20" transform="translate(-20)"', turn),
      click: rect('fill="#f00"', '<set fill="freeze" attributeName="fill" begin="click" to="#00f"/>'),
    };
    const stories = Object.entries(drawings).map(([id, drawing]) => ({ id, html: `<svg width="20" height="20">${drawing}</svg>` }));
    const attach = "this.parentElement.attachShadow({ mode: 'open' }).append(this.nextElementSibling)";
    stories.push({ id: 'shadow', html: `<div><img src="data:," onerror="${attach}">${stories[0]?.html}</div>` });
    buildStorybook(
      dir,
      stories.map(({ id, html }) => ({ id: `svg--${id}`, title: 'SVG', name: id, width: 100, height: 20, color: '#00f', html })),
    );
    const shots = path.join(dir, 'shots');
    ok(script('capture.ts', ['--static', path.join(dir, 'storybook-static'), '--out', shots, '--no-a11y'], dir));
    for (const { id, file } of manifestOf(shots)) assert.deepEqual(corner(path.join(shots, file ?? '')), [255, 0, 0], id);
    const { html } = readJson<{ html: string }>(path.join(shots, 'svg--attribute__light.snapshot.json'));
    assert.match(html, /<rect [^>]*fill="#f00"[^>]*><\/rect>/);
  });
});

describe('a story that extends Date, or uses what else the browser has for time, or sets a cookie that expires', () => {
  it('finds it as in any page', () => {
    const dir = path.join(tmp, 'time');
    const box = { title: 'Box', width: 100, height: 20, color: '#ff0000' };
    buildStorybook(dir, [
      { ...box, id: 'time--extends', name: 'Extends', extendsDate: true },
      { ...box, id: 'time--timers', name: 'Timers', timers: true },
      { ...box, id: 'time--cookie', name: 'Cookie', setsCookie: true },
    ]);
    const shots = path.join(dir, 'shots');
    ok(script('capture.ts', ['--static', path.join(dir, 'storybook-static'), '--out', shots, '--no-a11y'], dir));
    for (const { id, file } of manifestOf(shots)) assert.deepEqual(corner(path.join(shots, file ?? '')), [255, 0, 0], id);
  });
});

describe('a story taller than the window', () => {
  it('does not change how the next one is drawn', () => {
    const dir = path.join(tmp, 'tall');
    const box = { title: 'Text', width: 400, height: 20, color: '#ffffff', text: 'The quick brown fox jumps over the lazy dog' };
    buildStorybook(dir, [
      { ...box, id: 'text--before', name: 'Before' },
      { ...box, id: 'page--tall', name: 'Tall', height: 2000 },
      { ...box, id: 'text--after', name: 'After' },
      // Its root has no height: the whole page is captured.
      { ...box, id: 'page--absolute', name: 'Absolute', height: 0, text: '', child: 'position:absolute;top:0;width:9px;height:2500px' },
      { ...box, id: 'text--last', name: 'Last' },
    ]);
    const shots = path.join(dir, 'shots');
    const args = ['--static', path.join(dir, 'storybook-static'), '--out', shots, '--themes', 'light', '--no-a11y', '--concurrency', '1'];
    ok(script('capture.ts', args, dir));
    const [first, ...others] = ['before', 'after', 'last'].map((name) => readPng(path.join(shots, `text--${name}__light.png`)));
    assert.ok(readPng(path.join(shots, 'page--absolute__light.png')).height >= 2 * 2500);
    assert.deepEqual(
      others.map((other) => first?.data.equals(other.data)),
      [true, true],
    );
  });
});
