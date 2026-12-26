// The contrast check of the React Native accessibility checks (src/native-a11y): the colors measured in
// small synthetic screenshots, and what the check makes of them. No simulator needed.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { checkNativeA11y } from '../src/native-a11y/check.ts';
import { contrastRatio, parseColor } from '../src/native-a11y/color.ts';
import { isLargeText } from '../src/native-a11y/contrast.ts';
import { measureTextColors, type Image } from '../src/native-a11y/measure.ts';
import type { NativeTextElement } from '../src/native-a11y/types.ts';
import { blend, canvas, drawBlocks, drawText, hexRgb, ids, SCALE, set, text, tree, type Rgb } from './native-a11y-helpers.ts';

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
    assert.deepEqual(parseColor('hsl(0, 0%, 35%)'), { r: 89, g: 89, b: 89, a: 1 });
    assert.deepEqual(parseColor('hsla(-150 50% 40% / 50%)'), { r: 51, g: 102, b: 153, a: 0.5 });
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
    // #0066cc, 5.57:1, at 60% in linear light: no blend of the sRGB values is near it.
    const linear = canvas(240, 64, [255, 255, 255]);
    drawText(
      linear,
      frame,
      [
        [170, 184, 226],
        [255, 255, 255],
      ],
      { stroke: 1 },
    );
    assert.deepEqual(checkNativeA11y(tree([text({ frame, color: '#0066cc' })]), linear, { scale: SCALE }), r);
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
    for (const backgroundColor of [undefined, '#000000']) {
      const r = checkNativeA11y(tree([text({ frame, color: '#000000', backgroundColor })]), img, { scale: SCALE });
      assert.deepEqual(ids(r.violations), ['native-text-contrast:1']);
      assert.match(
        r.violations[0]?.nodes[0]?.failureSummary ?? '',
        /^Contrast 1\.00:1: the text \(declared #000000\) is drawn in the background color/,
      );
    }
    // Without a declared color an empty frame proves nothing.
    const unknown = checkNativeA11y(tree([text({ frame, color: undefined })]), img, { scale: SCALE });
    assert.deepEqual(unknown.violations, []);
    assert.match(unknown.incomplete[0]?.nodes[0]?.failureSummary ?? '', /no text pixels/);
  });

  it('asks to review text under something of its own color, like a white sheet over a blue button', () => {
    const covered = text({ frame: { x: 20, y: 20, width: 200, height: 24 }, color: '#ffffff', backgroundColor: '#1d4ed8' });
    const r = checkNativeA11y(tree([covered]), canvas(240, 64, [255, 255, 255]), { scale: SCALE });
    assert.deepEqual([ids(r.violations), ids(r.incomplete)], [[], ['native-text-contrast:1']]);
    assert.match(r.incomplete[0]?.nodes[0]?.failureSummary ?? '', /covered/);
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
    assert.deepEqual(r, { violations: [], incomplete: [] });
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
