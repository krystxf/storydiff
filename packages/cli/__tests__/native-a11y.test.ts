// The React Native accessibility checks (src/native-a11y): checks on recorded element trees and
// small synthetic screenshots. No simulator needed.

import assert from 'node:assert/strict';
import { before, describe, it, mock } from 'node:test';

import * as Effect from 'effect/Effect';
import * as Fiber from 'effect/Fiber';
import type { Scope } from 'effect/Scope';
import { WebSocketConstructor } from 'effect/socket/Socket';
import * as TestClock from 'effect/testing/TestClock';
import { PNG } from 'pngjs';

import type { A11yResults } from '../src/lib.ts';
import { checkNativeA11y } from '../src/native-a11y/check.ts';
import { contrastRatio, parseColor } from '../src/native-a11y/color.ts';
import { isLargeText } from '../src/native-a11y/contrast.ts';
import { measureTextColors, type Image } from '../src/native-a11y/measure.ts';
import { RESULT_EVENT } from '../src/native-a11y/probe.ts';
import { A11Y_OFF_REASON, nativeA11yRun, PROBE_MISSING_REASON } from '../src/native-a11y/story.ts';
import type { NativeA11yResults, NativeElement, NativeTextElement, NativeTree } from '../src/native-a11y/types.ts';

type Rgb = [number, number, number];
const SCALE = 3;

function hexRgb(hex: string): Rgb {
  const c = parseColor(hex)!;
  return [c.r, c.g, c.b];
}

/** A width×height (pt) screenshot at 3x, filled with `bg`. */
function canvas(width: number, height: number, bg: Rgb): Image {
  const w = width * SCALE;
  const h = height * SCALE;
  const data = new Uint8Array(w * h * 4);
  for (let i = 0; i < w * h; i++) data.set([...bg, 255], i * 4);
  return { width: w, height: h, data };
}

function set(img: Image, x: number, y: number, c: Rgb) {
  if (x < 0 || y < 0 || x >= img.width || y >= img.height) return;
  img.data.set([Math.round(c[0]), Math.round(c[1]), Math.round(c[2]), 255], (y * img.width + x) * 4);
}

function blend(a: Rgb, b: Rgb, t: number): Rgb {
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
}

/**
 * Fake glyphs inside a text frame (pt): `stroke` px wide strokes (3 by default) with anti-aliased
 * 1 px edges, inset from the frame like real text in a React Native text box. `coverage` < 1 draws
 * strokes that never reach the full text color (thin fonts at a low scale).
 */
function drawText(
  img: Image,
  frame: { x: number; y: number; width: number; height: number },
  [fg, bg]: [Rgb, Rgb],
  { coverage = 1, stroke = 3 } = {},
) {
  const x0 = frame.x * SCALE + 6;
  const x1 = (frame.x + frame.width) * SCALE - 6;
  const y0 = frame.y * SCALE + 8;
  const y1 = (frame.y + frame.height) * SCALE - 8;
  for (let x = x0; x + stroke + 2 < x1; x += stroke + 6) {
    for (let y = y0; y < y1; y++) {
      set(img, x, y, blend(bg, fg, 0.5 * coverage));
      for (let k = 1; k <= stroke; k++) set(img, x + k, y, blend(bg, fg, coverage));
      set(img, x + stroke + 1, y, blend(bg, fg, 0.3 * coverage));
    }
  }
}

/** Solid 20×24 px blocks of `fg` inside a text frame (pt): glyphs as thick as they get. */
function drawBlocks(img: Image, frame: { x: number; y: number; width: number; height: number }, fg: Rgb) {
  const y0 = frame.y * SCALE + 12;
  for (let x = frame.x * SCALE + 8; x + 20 < (frame.x + frame.width) * SCALE - 8; x += 30) {
    for (let y = y0; y < y0 + 24; y++) for (let k = 0; k < 20; k++) set(img, x + k, y, fg);
  }
}

function text(overrides: Partial<NativeTextElement> & { frame: NativeTextElement['frame'] }): NativeTextElement {
  return {
    id: 't',
    kind: 'text',
    hostType: 'RCTText',
    path: 'Story > RCTView > RCTText',
    text: 'Hello',
    fontSize: 16,
    fontWeight: '400',
    ...overrides,
  };
}

function tree(elements: NativeElement[], platform = 'ios'): NativeTree {
  return { source: 'rn-fiber-probe', platform, storyId: 'test--story', elements };
}

const ids = (r: NativeA11yResults['violations']) => r.map((rule) => `${rule.id}:${rule.nodes.length}`).sort();

/** A story with one text element drawn on `bg` in `fg`, checked. */
function checkText(fg: string, bg: string, el: Partial<NativeTextElement> = {}, coverage = 1) {
  const frame = { x: 20, y: 20, width: 200, height: 24 };
  const img = canvas(240, 64, hexRgb(bg));
  drawText(img, frame, [hexRgb(fg), hexRgb(bg)], { coverage });
  return checkNativeA11y(tree([text({ frame, color: fg, ...el })]), img, { scale: SCALE });
}

describe('native-a11y: colors', () => {
  it('computes WCAG contrast', () => {
    assert.equal(contrastRatio(parseColor('#000')!, parseColor('#fff')!), 21);
    assert.equal(contrastRatio(parseColor('#fff')!, parseColor('#fff')!), 1);
    assert.equal(Math.round(contrastRatio(parseColor('#767676')!, parseColor('#ffffff')!) * 100) / 100, 4.54);
  });

  it('parses React Native color strings and leaves the rest unresolved', () => {
    assert.deepEqual(parseColor('#3c87f7'), { r: 60, g: 135, b: 247, a: 1 });
    assert.deepEqual(parseColor('rgba(0, 0, 0, 0.5)'), { r: 0, g: 0, b: 0, a: 0.5 });
    assert.deepEqual(parseColor('#fff8'), { r: 255, g: 255, b: 255, a: 0x88 / 255 });
    assert.deepEqual(parseColor('white'), { r: 255, g: 255, b: 255, a: 1 });
    assert.equal(parseColor('systemBlue'), null);
    assert.equal(parseColor(undefined), null);
  });

  it('knows WCAG large text: 24pt, or 18.66pt bold', () => {
    assert.equal(isLargeText(24, '400'), true);
    assert.equal(isLargeText(23, '400'), false);
    assert.equal(isLargeText(19, '700'), true);
    assert.equal(isLargeText(19, 'bold'), true);
    assert.equal(isLargeText(18, '700'), false);
    assert.equal(isLargeText(19, '600'), false);
  });
});

describe('native-a11y: text contrast from the screenshot', () => {
  it('passes black on white and white on black (light and dark themes)', () => {
    for (const [fg, bg] of [
      ['#000000', '#ffffff'],
      ['#ffffff', '#000000'],
      ['#B0B4BA', '#2E3135'],
    ] as const) {
      const r = checkText(fg, bg);
      assert.deepEqual(r.violations, [], `${fg} on ${bg}`);
      assert.deepEqual(r.incomplete, [], `${fg} on ${bg}`);
    }
  });

  it('fails gray on white with the measured ratio and both colors', () => {
    const r = checkText('#999999', '#ffffff');
    assert.deepEqual(ids(r.violations), ['native-text-contrast:1']);
    const n = r.violations[0]?.nodes[0];
    assert.match(n?.failureSummary ?? '', /^Contrast 2\.84:1 \(text #999999 on #ffffff\), needs 4\.5:1 for normal text, 16pt/);
    assert.match(n?.failureSummary ?? '', /matches the declared color #999999/);
    assert.deepEqual(n?.rect, { x: 60, y: 60, width: 600, height: 72 });
    assert.deepEqual(n?.target, ['RCTText "Hello"'], 'the text: what tells a new issue from an old one');
    assert.equal(r.violations[0]?.impact, 'serious');
    assert.match(r.violations[0]?.helpUrl, /^https:\/\/www\.w3\.org\/WAI\/WCAG22\/Understanding\/contrast-minimum/);
  });

  it('applies the large-text threshold (3:1) from the declared font', () => {
    assert.deepEqual(checkText('#888888', '#ffffff', { fontSize: 24 }).violations, []); // 3.54:1, large
    assert.deepEqual(ids(checkText('#888888', '#ffffff', { fontSize: 18 }).violations), ['native-text-contrast:1']);
    assert.deepEqual(checkText('#888888', '#ffffff', { fontSize: 19, fontWeight: '700' }).violations, []);
    assert.deepEqual(ids(checkText('#aaaaaa', '#ffffff', { fontSize: 24 }).violations), ['native-text-contrast:1']); // 2.32:1
  });

  it('only asks for review between 3:1 and 4.5:1 when the font size is unknown', () => {
    const r = checkText('#888888', '#ffffff', { fontSize: undefined });
    assert.deepEqual(r.violations, []);
    assert.deepEqual(ids(r.incomplete), ['native-text-contrast:1']);
    assert.match(r.incomplete[0]?.nodes[0]?.failureSummary ?? '', /Passes if the text is large/);
  });

  it('reports "cannot determine" for text on a gradient or image, never a violation', () => {
    const frame = { x: 20, y: 20, width: 200, height: 24 };
    const img = canvas(240, 64, [255, 255, 255]);
    for (let y = 0; y < img.height; y++) for (let x = 0; x < img.width; x++) set(img, x, y, [x % 256, 120, 255 - (x % 256)]);
    drawText(img, frame, [
      [255, 255, 255],
      [128, 120, 128],
    ]);
    const r = checkNativeA11y(tree([text({ frame, color: '#ffffff' })]), img, { scale: SCALE });
    assert.deepEqual(r.violations, []);
    assert.deepEqual(ids(r.incomplete), ['native-text-contrast:1']);
    assert.match(r.incomplete[0]?.nodes[0]?.failureSummary ?? '', /background around the text is not one color/);
  });

  it('reports "cannot determine" when a third color is in the frame (icon, emoji, colored span)', () => {
    const frame = { x: 20, y: 20, width: 200, height: 24 };
    const img = canvas(240, 64, [255, 255, 255]);
    drawText(img, frame, [
      [0, 0, 0],
      [255, 255, 255],
    ]);
    drawText(img, { x: 120, y: 20, width: 60, height: 24 }, [
      [220, 0, 0],
      [255, 255, 255],
    ]); // a red span
    const r = checkNativeA11y(tree([text({ frame, color: '#000000' })]), img, { scale: SCALE });
    assert.deepEqual(r.violations, []);
    assert.match(r.incomplete[0]?.nodes[0]?.failureSummary ?? '', /more than two colors/);
  });

  it('uses the declared color when hairline strokes never reach it (thin text)', () => {
    // #595959 on white is 7:1; 1 px strokes at 60% coverage measure about 2.6:1.
    const frame = { x: 20, y: 20, width: 200, height: 24 };
    const hairlines = (color?: string) => {
      const img = canvas(240, 64, [255, 255, 255]);
      drawText(
        img,
        frame,
        [
          [0x59, 0x59, 0x59],
          [255, 255, 255],
        ],
        { coverage: 0.6, stroke: 1 },
      );
      return checkNativeA11y(tree([text({ frame, color })]), img, { scale: SCALE });
    };
    const r = hairlines('#595959');
    assert.deepEqual(r.violations, []);
    assert.deepEqual(r.incomplete, []);
    // Without a declared color the measured (lighter) color is all there is: reported, honestly.
    assert.deepEqual(ids(hairlines(undefined).violations), ['native-text-contrast:1']);
  });

  it('trusts the measured color of thick strokes drawn lighter than declared (an animated opacity, an overlay)', () => {
    const frame = { x: 20, y: 20, width: 200, height: 24 };
    const img = canvas(240, 64, [255, 255, 255]);
    drawBlocks(img, frame, hexRgb('#b3b3b3'));
    const r = checkNativeA11y(tree([text({ frame, color: '#000000' })]), img, { scale: SCALE });
    assert.deepEqual(ids(r.violations), ['native-text-contrast:1']);
    assert.match(r.violations[0]?.nodes[0]?.failureSummary ?? '', /^Contrast 2\.09:1 \(text #b3b3b3 on #ffffff\)/);
    assert.match(r.violations[0]?.nodes[0]?.failureSummary ?? '', /declared #000000 but the screen shows #b3b3b3/);
    // 3 px stems that do not reach the declared color are not hairlines either.
    const stems = canvas(240, 64, [255, 255, 255]);
    drawText(
      stems,
      frame,
      [
        [0x59, 0x59, 0x59],
        [255, 255, 255],
      ],
      { coverage: 0.6 },
    );
    assert.deepEqual(ids(checkNativeA11y(tree([text({ frame, color: '#595959' })]), stems, { scale: SCALE }).violations), [
      'native-text-contrast:1',
    ]);
  });

  it('accounts for opacity: the declared color at its opacity is what the screen shows', () => {
    const frame = { x: 20, y: 20, width: 200, height: 24 };
    const img = canvas(240, 64, [255, 255, 255]);
    drawText(img, frame, [blend([255, 255, 255], [0, 0, 0], 0.35), [255, 255, 255]]);
    const r = checkNativeA11y(tree([text({ frame, color: '#000000', opacity: 0.35 })]), img, { scale: SCALE });
    assert.deepEqual(ids(r.violations), ['native-text-contrast:1']);
    assert.match(r.violations[0]?.nodes[0]?.failureSummary ?? '', /matches the declared color #000000 at opacity 0\.35/);
  });

  it('fails text drawn in the background color (a dark-mode bug), 1:1', () => {
    const frame = { x: 20, y: 20, width: 200, height: 24 };
    const img = canvas(240, 64, [0, 0, 0]);
    const r = checkNativeA11y(tree([text({ frame, color: '#000000' })]), img, { scale: SCALE });
    assert.deepEqual(ids(r.violations), ['native-text-contrast:1']);
    assert.match(
      r.violations[0]?.nodes[0]?.failureSummary ?? '',
      /^Contrast 1\.00:1: the text \(declared #000000\) is drawn in the background color/,
    );
    // Without a declared color an empty frame proves nothing.
    const unknown = checkNativeA11y(tree([text({ frame, color: undefined })]), img, { scale: SCALE });
    assert.deepEqual(unknown.violations, []);
    assert.match(unknown.incomplete[0]?.nodes[0]?.failureSummary ?? '', /no text pixels/);
  });

  it('skips invisible text: opacity 0 or a transparent color', () => {
    const frame = { x: 20, y: 20, width: 200, height: 24 };
    const img = canvas(240, 64, [255, 255, 255]);
    const none = { violations: [], incomplete: [] };
    assert.deepEqual(checkNativeA11y(tree([text({ frame, color: '#000000', opacity: 0 })]), img, { scale: SCALE }), none);
    assert.deepEqual(checkNativeA11y(tree([text({ frame, opacity: 0 })]), img, { scale: SCALE }), none);
    for (const color of ['transparent', 'rgba(0, 0, 0, 0)', '#00000000']) {
      assert.deepEqual(checkNativeA11y(tree([text({ frame, color })]), img, { scale: SCALE }), none, color);
    }
    // An opaque color that is the background's is still the 1:1 violation.
    assert.deepEqual(ids(checkNativeA11y(tree([text({ frame, color: '#ffffff' })]), img, { scale: SCALE }).violations), [
      'native-text-contrast:1',
    ]);
  });

  it('asks to review text that seems to be on the screen although its props say opacity 0 (a native fade-in)', () => {
    const faded = checkText('#cccccc', '#ffffff', { opacity: 0 });
    assert.deepEqual(ids(faded.incomplete), ['native-text-contrast:1']);
    assert.match(
      faded.incomplete[0]?.nodes[0]?.failureSummary ?? '',
      /^Contrast 1\.60:1 \(text #cccccc on #ffffff\).* props say opacity 0/,
    );
    // Not a violation: a loading button's hidden label has the color of the spinner over it.
    assert.deepEqual(faded.violations, []);
    assert.deepEqual(checkText('#333333', '#ffffff', { opacity: 0 }), { violations: [], incomplete: [] }, 'readable');
    // Pixels of another color, or where a visible text is, are not this text: a label that swaps with another.
    assert.deepEqual(checkText('#cccccc', '#ffffff', { opacity: 0, color: '#ff0000' }), { violations: [], incomplete: [] });
    assert.deepEqual(checkText('#cccccc', '#ffffff', { color: 'transparent' }), { violations: [], incomplete: [] });
    const frame = { x: 20, y: 20, width: 200, height: 24 };
    const img = canvas(240, 64, [255, 255, 255]);
    drawText(img, frame, [hexRgb('#cccccc'), [255, 255, 255]]);
    const label = { frame, color: '#cccccc' };
    const swapped = checkNativeA11y(tree([text({ ...label, text: 'Off', opacity: 0 }), text({ ...label, text: 'On' })]), img, {
      scale: SCALE,
    });
    assert.deepEqual(
      swapped.violations.map((v) => v.nodes.map((n) => n.target[0])),
      [['RCTText "On"']],
    );
  });

  it('skips disabled text and off-screen text', () => {
    assert.deepEqual(checkText('#bbbbbb', '#eeeeee', { disabled: true }), { violations: [], incomplete: [] });
    const img = canvas(100, 40, [255, 255, 255]);
    const r = checkNativeA11y(tree([text({ frame: { x: 300, y: 300, width: 50, height: 20 }, color: '#999' })]), img, { scale: SCALE });
    assert.deepEqual(r.violations, []);
  });

  it('measures exact colors on a real anti-aliased capture: #3c87f7 on white', () => {
    // A recorded probe element from the demo app (ThemedText "linkPrimary", light theme).
    const recorded = {
      id: 'e2',
      hostType: 'RCTText',
      path: 'Story > RCTView > RCTView > RCTText',
      kind: 'text',
      text: 'Primary link',
      color: '#3c87f7',
      fontSize: 14,
      backgroundColor: '#ffffff',
      frame: { x: 24, y: 71, width: 342, height: 30.33 },
    } as const;
    const img = canvas(390, 120, [255, 255, 255]);
    drawText(img, recorded.frame, [
      [0x3c, 0x87, 0xf7],
      [255, 255, 255],
    ]);
    const r = checkNativeA11y(tree([recorded]), img, { scale: SCALE });
    assert.match(r.violations[0]?.nodes[0]?.failureSummary ?? '', /^Contrast 3\.49:1 \(text #3c87f7 on #ffffff\)/);
  });
});

describe('native-a11y: names and touch targets', () => {
  // Recorded from the demo app's spike story on an iPhone 17e simulator (probe output, trimmed).
  const recorded: NativeElement[] = [
    {
      id: 'e3',
      hostType: 'RCTView',
      path: 'Story > RCTView > RCTView > RCTView > RCTView',
      accessible: true,
      state: {},
      kind: 'touchable',
      name: '',
      nativeChildren: ['ViewManagerAdapter_SymbolModule'],
      frame: { x: 40, y: 87, width: 20, height: 20 },
    },
    {
      id: 'e5',
      hostType: 'RCTView',
      path: 'Story > RCTView > RCTView > RCTView > RCTView',
      accessible: true,
      label: 'Close',
      state: {},
      kind: 'touchable',
      name: 'Close',
      frame: { x: 64, y: 87, width: 20, height: 20 },
    },
    {
      id: 'e7',
      hostType: 'RCTView',
      path: 'Story > RCTView > RCTView > RCTView',
      accessible: true,
      label: 'Settings',
      state: {},
      hitSlop: { top: 12, left: 12, bottom: 12, right: 12 },
      kind: 'touchable',
      name: 'Settings',
      frame: { x: 40, y: 119, width: 20, height: 20 },
    },
    {
      id: 'e9',
      hostType: 'RCTView',
      path: 'Story > RCTView > RCTView > RCTView',
      accessible: true,
      role: 'button',
      state: {},
      kind: 'touchable',
      name: 'Big enough button',
      frame: { x: 40, y: 151, width: 310, height: 45 },
    },
    {
      id: 'e11',
      hostType: 'RCTView',
      path: 'Story > RCTView > RCTView > RCTView',
      accessible: true,
      state: {},
      kind: 'touchable',
      name: '',
      frame: { x: 40, y: 208, width: 48, height: 48 },
    },
    {
      id: 'e12',
      hostType: 'RCTView',
      path: 'Story > RCTView > RCTView > RCTView',
      hidden: true,
      accessible: true,
      state: {},
      kind: 'touchable',
      name: '',
      frame: { x: 40, y: 268, width: 48, height: 48 },
    },
    {
      id: 'e13',
      hostType: 'RCTImageView',
      path: 'Story > RCTView > RCTView > RCTImageView',
      kind: 'image',
      name: '',
      frame: { x: 40, y: 328, width: 40, height: 40 },
    },
    {
      id: 'e14',
      hostType: 'RCTImageView',
      path: 'Story > RCTView > RCTView > RCTImageView',
      accessible: true,
      kind: 'image',
      name: '',
      frame: { x: 40, y: 380, width: 40, height: 40 },
    },
    {
      id: 'e15',
      hostType: 'RCTImageView',
      path: 'Story > RCTView > RCTView > RCTImageView',
      accessible: true,
      label: 'React logo',
      kind: 'image',
      name: 'React logo',
      frame: { x: 40, y: 432, width: 40, height: 40 },
    },
  ];
  const blank = canvas(390, 500, [255, 255, 255]);
  const results = checkNativeA11y(tree(recorded), blank, { scale: SCALE });
  const nodesOf = (list: NativeA11yResults['violations'], id: string) => list.find((r) => r.id === id)?.nodes ?? [];

  it('flags a touchable with no name, and only asks for review when a native child may name it', () => {
    assert.deepEqual(
      nodesOf(results.violations, 'native-touchable-name').map((n) => n.html),
      ['<RCTView accessible={true} frame="40,208 48×48" />'],
    );
    const review = nodesOf(results.incomplete, 'native-touchable-name');
    assert.equal(review.length, 1);
    assert.match(review[0]?.failureSummary ?? '', /ViewManagerAdapter_SymbolModule, which may supply a name natively/);
  });

  it('names each element in its own target, so the report can tell which ones are new', () => {
    const unnamed = (x: number): NativeElement => ({
      id: `u${x}`,
      hostType: 'RCTView',
      path: 'Story > RCTView > RCTView#toolbar > RCTView',
      accessible: true,
      kind: 'touchable',
      name: '',
      frame: { x, y: 0, width: 48, height: 48 },
    });
    const r = checkNativeA11y(tree([unnamed(0), unnamed(100), unnamed(200)]), canvas(300, 60, [255, 255, 255]), { scale: SCALE });
    assert.deepEqual(
      nodesOf(r.violations, 'native-touchable-name').map((n) => n.target[0]),
      ['RCTView#toolbar > RCTView', 'RCTView#toolbar > RCTView (2)', 'RCTView#toolbar > RCTView (3)'],
    );
    assert.deepEqual(
      nodesOf(results.violations, 'native-target-size').map((n) => n.target[0]),
      ['Story > RCTView > RCTView > RCTView > RCTView', 'RCTView "Close"'],
    );
  });

  it('names targets by id, then by text and role, then by path, so a wrapper View changes few', () => {
    const els = (wrapper: string): NativeElement[] => [
      {
        id: 'a',
        hostType: 'RCTView',
        path: `Story${wrapper} > RCTView#save`,
        testID: 'save',
        kind: 'touchable',
        name: '',
        frame: { x: 0, y: 0, width: 48, height: 48 },
      },
      {
        id: 'b',
        hostType: 'RCTView',
        path: `Story${wrapper} > RCTView#native`,
        nativeID: 'native',
        kind: 'touchable',
        name: '',
        frame: { x: 0, y: 60, width: 48, height: 48 },
      },
      {
        id: 'c',
        hostType: 'RCTView',
        path: `Story${wrapper} > RCTView`,
        role: 'button',
        kind: 'touchable',
        name: '',
        label: '',
        frame: { x: 0, y: 120, width: 48, height: 48 },
      },
      {
        id: 'd',
        hostType: 'RCTView',
        path: `Story${wrapper} > RCTView#bar > RCTView`,
        kind: 'touchable',
        name: '',
        frame: { x: 0, y: 180, width: 48, height: 48 },
      },
      {
        id: 'e',
        hostType: 'RCTView',
        path: `Story${wrapper} > RCTView`,
        role: 'button',
        kind: 'touchable',
        name: '',
        frame: { x: 0, y: 240, width: 20, height: 20 },
      },
      {
        id: 'f',
        hostType: 'RCTView',
        path: `Story${wrapper} > RCTView`,
        role: 'button',
        kind: 'touchable',
        name: 'Save',
        frame: { x: 0, y: 300, width: 20, height: 20 },
      },
    ];
    const targets = (wrapper: string) =>
      checkNativeA11y(tree(els(wrapper)), canvas(60, 340, [255, 255, 255]), { scale: SCALE }).violations.flatMap((r) =>
        r.nodes.map((n) => `${r.id} ${n.target[0]}`),
      );
    const plain = targets('');
    assert.deepEqual(
      plain.filter((t) => t.startsWith('native-touchable-name')),
      [
        'native-touchable-name RCTView#save',
        'native-touchable-name RCTView#native',
        'native-touchable-name Story > RCTView',
        'native-touchable-name RCTView#bar > RCTView',
        'native-touchable-name Story > RCTView (2)',
      ],
    );
    assert.ok(plain.includes('native-target-size-hig button "Save"'));
    // With a wrapper View only the targets that fell back to the story root's path change.
    const wrapped = targets(' > RCTView');
    const changed = plain.filter((t) => !wrapped.includes(t));
    assert.equal(changed.length, 3);
    assert.ok(
      changed.every((t) => / Story > RCTView( \(2\))?$/.test(t)),
      changed.join('\n'),
    );
  });

  it('flags an image marked accessible without a name, not a decorative one', () => {
    const nodes = nodesOf(results.violations, 'native-image-name');
    assert.deepEqual(
      nodes.map((n) => n.rect),
      [{ x: 120, y: 1140, width: 120, height: 120 }],
    );
  });

  it('flags tiny targets next to each other (WCAG 2.5.8) and counts hitSlop', () => {
    assert.deepEqual(
      nodesOf(results.violations, 'native-target-size').map((n) => n.failureSummary),
      [
        'Touch area 20×20 pt: under 24×24 and too close to another target.',
        'Touch area 20×20 pt: under 24×24 and too close to another target.',
      ],
    );
    // Settings: 20×20 with hitSlop 12 is 44×44, which passes both.
    const all = [...results.violations, ...results.incomplete].flatMap((r) => r.nodes.map((n) => n.html));
    assert.ok(!all.some((h) => h.includes('Settings')));
  });

  it('reports the platform minimum (44 pt iOS, 48 dp Android) as minor', () => {
    const el = (w: number, h: number, x = 0): NativeElement => ({
      id: `b${x}`,
      hostType: 'RCTView',
      path: 'Story > RCTView',
      accessible: true,
      kind: 'touchable',
      name: 'Go',
      frame: { x, y: 0, width: w, height: h },
    });
    const img = canvas(400, 60, [255, 255, 255]);
    const ios = checkNativeA11y(tree([el(342, 24)]), img, { scale: SCALE });
    assert.deepEqual(ids(ios.violations), ['native-target-size-hig:1']);
    assert.equal(ios.violations[0]?.impact, 'minor');
    assert.match(ios.violations[0]?.nodes[0]?.failureSummary ?? '', /^Touch area 342×24 pt, under the 44×44 pt platform minimum/);
    assert.deepEqual(checkNativeA11y(tree([el(46, 46)]), img, { scale: SCALE }).violations, []);
    assert.deepEqual(ids(checkNativeA11y(tree([el(46, 46)], 'android'), img, { scale: SCALE }).violations), ['native-target-size-hig:1']);
    // A lone 20×20 target meets WCAG's spacing exception: only the platform minimum is reported.
    assert.deepEqual(ids(checkNativeA11y(tree([el(20, 20), el(100, 100, 200)]), img, { scale: SCALE }).violations), [
      'native-target-size-hig:1',
    ]);
  });

  it('skips hidden touchables and ones inside another accessible element for names', () => {
    const inner: NativeElement = {
      id: 'x',
      hostType: 'RCTView',
      path: 'Story > RCTView > RCTView',
      kind: 'touchable',
      name: '',
      insideAccessible: true,
      frame: { x: 0, y: 0, width: 50, height: 50 },
    };
    assert.deepEqual(checkNativeA11y(tree([inner]), canvas(60, 60, [255, 255, 255]), { scale: SCALE }), { violations: [], incomplete: [] });
  });

  it('shows 20 elements of a rule but keeps every target, so a fixed one does not make the 21st new', () => {
    const buttons = (skip?: number): NativeElement[] =>
      Array.from({ length: 25 }, (_, i) => i + 1)
        .filter((n) => n !== skip)
        .map((n) => ({
          id: `b${n}`,
          hostType: 'RCTView',
          path: `Story > RCTView > RCTView#b${n}`,
          accessible: true,
          kind: 'touchable',
          name: '',
          frame: { x: 0, y: n * 50, width: 48, height: 48 },
        }));
    const img = canvas(60, 1300, [255, 255, 255]);
    const rule = (els: NativeElement[]) =>
      checkNativeA11y(tree(els), img, { scale: SCALE }).violations.find((r) => r.id === 'native-touchable-name')!;
    const base = rule(buttons());
    assert.equal(base.nodes.length, 20);
    assert.equal(base.allTargets?.length, 25);
    assert.deepEqual(
      base.allTargets?.slice(0, 20),
      base.nodes.map((n) => n.target[0]),
    );
    // The comparison the diff makes, by rule and target: with every target nothing in the head is new.
    const head = rule(buttons(3));
    const known = new Set(base.allTargets);
    assert.deepEqual(
      (head.allTargets ?? []).filter((t) => !known.has(t)),
      [],
    );
    const shownOnly = new Set(base.nodes.map((n) => n.target[0]));
    assert.deepEqual(
      head.nodes.map((n) => n.target[0]).filter((t) => !shownOnly.has(t)),
      ['RCTView#b21'],
    );
    // A rule with 20 elements or fewer has none: its nodes are all of them.
    assert.equal(rule(buttons().slice(0, 20)).allTargets, undefined);
  });

  it("returns the report's A11yResults shape", () => {
    for (const rule of [...results.violations, ...results.incomplete]) {
      assert.deepEqual(Object.keys(rule).sort(), ['help', 'helpUrl', 'id', 'impact', 'nodes']);
      assert.match(rule.id, /^native-/);
      for (const n of rule.nodes) {
        assert.ok(Array.isArray(n.target) && typeof n.html === 'string' && typeof n.failureSummary === 'string');
        assert.deepEqual(Object.keys(n.rect).sort(), ['height', 'width', 'x', 'y']);
      }
    }
  });

  it('takes a screenshot as pngjs decodes it, as capture reads it', () => {
    const img = canvas(240, 64, [255, 255, 255]);
    drawText(img, { x: 20, y: 20, width: 200, height: 24 }, [
      [0x99, 0x99, 0x99],
      [255, 255, 255],
    ]);
    const png = new PNG({ width: img.width, height: img.height });
    png.data = Buffer.from(img.data);
    const r = checkNativeA11y(
      tree([text({ frame: { x: 20, y: 20, width: 200, height: 24 }, color: '#999999' })]),
      PNG.sync.read(PNG.sync.write(png)),
      { scale: SCALE },
    );
    // The report's type: the panel, the diff and the JSON take native results as they are.
    const shaped: A11yResults = r;
    assert.equal(shaped.violations[0]?.id, 'native-text-contrast');
    assert.deepEqual(r.violations[0]?.nodes[0]?.rect, { x: 60, y: 60, width: 600, height: 72 });
  });
});

describe('native-a11y: measureTextColors', () => {
  it('finds the background on the edge and the text as the far cluster', () => {
    const img = canvas(240, 64, [0xe0, 0xe1, 0xe6]);
    drawText(img, { x: 20, y: 20, width: 200, height: 24 }, [
      [0x60, 0x64, 0x6c],
      [0xe0, 0xe1, 0xe6],
    ]);
    const m = measureTextColors(img, { x: 60, y: 60, width: 600, height: 72 });
    assert.equal(m.status, 'measured');
    if (m.status !== 'measured') return;
    assert.deepEqual(m.fg, { r: 0x60, g: 0x64, b: 0x6c });
    assert.deepEqual(m.bg, { r: 0xe0, g: 0xe1, b: 0xe6 });
    assert.equal(m.strokeWidth, 3);
  });

  it('measures how thick the strokes are: hairlines, stems and solid blocks', () => {
    const frame = { x: 20, y: 20, width: 200, height: 24 };
    const widthOf = (draw: (img: Image) => void) => {
      const img = canvas(240, 64, [255, 255, 255]);
      draw(img);
      const m = measureTextColors(img, { x: 60, y: 60, width: 600, height: 72 });
      return m.status === 'measured' ? m.strokeWidth : m.reason;
    };
    const black: [Rgb, Rgb] = [
      [0, 0, 0],
      [255, 255, 255],
    ];
    assert.equal(
      widthOf((img) => drawText(img, frame, black, { stroke: 1 })),
      1,
    );
    assert.equal(
      widthOf((img) => drawText(img, frame, black, { stroke: 5 })),
      5,
    );
    assert.equal(
      widthOf((img) => drawBlocks(img, frame, [0, 0, 0])),
      20,
    );
  });
});

describe('native-a11y: a capture pass', () => {
  const screenshot = canvas(100, 100, [255, 255, 255]);
  const unnamed: NativeElement = {
    id: 'u',
    hostType: 'RCTView',
    path: 'Story > RCTView',
    accessible: true,
    kind: 'touchable',
    name: '',
    frame: { x: 10, y: 10, width: 50, height: 50 },
  };
  /** A fake app: answers each request with the tree `answer` gives, or not at all. */
  const withApp = <E>(answer: (n: number) => NativeTree | undefined, pass: Effect.Effect<void, E, WebSocketConstructor | Scope>) => {
    let n = 0;
    const socket = Object.assign(new EventTarget(), {
      readyState: 0,
      close() {},
      send(data: unknown) {
        // oxlint-disable-next-line typescript/no-unsafe-type-assertion
        const { requestId } = (JSON.parse(String(data)) as { args: [{ requestId: string }] }).args[0];
        const tree = answer(n++);
        const message = JSON.stringify({ type: RESULT_EVENT, args: [{ requestId, tree }] });
        if (tree) socket.dispatchEvent(new MessageEvent('message', { data: message }));
      },
    });
    const open = () => {
      queueMicrotask(() => socket.dispatchEvent(new Event('open')));
      return socket;
    };
    return pass.pipe(
      Effect.provideService(WebSocketConstructor, open),
      Effect.scoped,
      Effect.provide(TestClock.layer()),
      Effect.runPromise,
    );
  };
  /** What a check gives, once the app had the time to answer. */
  const waitFor = Effect.fnUntraced(function* <A, E, R>(check: Effect.Effect<A, E, R>) {
    const checking = yield* Effect.forkChild(check);
    yield* TestClock.adjust('5 seconds');
    return yield* Fiber.join(checking);
  });
  const options = { channel: 'http://127.0.0.1:1', platform: 'ios' as const, enabled: true };
  before(() => mock.method(console, 'warn', () => {}));

  it("checks each story, at the scale the app's root view gives the screenshot", () =>
    withApp(
      () => ({ ...tree([unnamed]), storyId: 's', window: { width: 100, height: 100 } }),
      Effect.gen(function* () {
        const run = yield* nativeA11yRun(options);
        const r = yield* run.check({ storyId: 's', screenshot });
        assert.deepEqual(r!.violations[0]?.nodes[0]?.rect, { x: 30, y: 30, width: 150, height: 150 });
        assert.deepEqual({ ...run.status(), ms: undefined }, { checked: true, stories: 1, ms: undefined });
      }),
    ));

  it("finds an element below Android's status bar, which the app's coordinates leave out", () =>
    withApp(
      () => ({ ...tree([unnamed]), storyId: 's' }),
      Effect.gen(function* () {
        const run = yield* nativeA11yRun({ ...options, scale: 2, top: 40 });
        const r = yield* run.check({ storyId: 's', screenshot });
        assert.deepEqual(r!.violations[0]?.nodes[0]?.rect, { x: 20, y: 60, width: 100, height: 100 });
      }),
    ));

  it('stops after two stories the app did not answer, and says how to add the probe', async () => {
    const asked: number[] = [];
    await withApp(
      (n) => void asked.push(n),
      Effect.gen(function* () {
        const run = yield* nativeA11yRun(options);
        for (const storyId of ['a', 'b', 'c']) assert.equal(yield* waitFor(run.check({ storyId, screenshot })), undefined);
        assert.deepEqual(run.status(), { checked: false, reason: PROBE_MISSING_REASON, stories: 0 });
      }),
    );
    assert.equal(asked.length, 2, 'no third wait');
  });

  it('skips a story the app answered for with another one, and goes on', () =>
    withApp(
      (n) => ({ ...tree([unnamed]), storyId: n < 2 ? 'old' : 'b' }),
      Effect.gen(function* () {
        const run = yield* nativeA11yRun({ ...options, scale: SCALE });
        assert.equal(yield* waitFor(run.check({ storyId: 'a', screenshot })), undefined);
        assert.ok(yield* run.check({ storyId: 'b', screenshot }));
        assert.equal(run.status().stories, 1);
      }),
    ));

  it('does nothing when turned off', () =>
    withApp(
      () => assert.fail('asked'),
      Effect.gen(function* () {
        const run = yield* nativeA11yRun({ ...options, enabled: false });
        assert.equal(yield* run.check({ storyId: 'a', screenshot }), undefined);
        assert.deepEqual(run.status(), { checked: false, reason: A11Y_OFF_REASON, stories: 0 });
      }),
    ));
});
