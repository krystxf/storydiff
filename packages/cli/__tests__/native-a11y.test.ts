// The React Native accessibility checks (src/native-a11y) of names and touch targets, on recorded
// element trees, and the shape of the results. No simulator needed.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { PNG } from 'pngjs';

import { checkNativeA11y } from '../src/native-a11y/check.ts';
import type { NativeA11yResults, NativeElement } from '../src/native-a11y/types.ts';
import type { A11yResults } from '../src/report.ts';
import { canvas, drawText, ids, SCALE, text, tree } from './native-a11y-helpers.ts';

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
    // As React Native on Android measures 48 dp, depending on where it is.
    assert.deepEqual(checkNativeA11y(tree([el(48, 47.999969482421875)], 'android'), img, { scale: SCALE }).violations, []);
    // Two of 20 dp whose centers are 24 dp apart, and one whose center is 12 dp from the edge of another, are far enough apart.
    for (const [first, second] of [
      [
        { y: 1.1428571939468384, height: 20.19047737121582 },
        { y: 25.14285659790039, height: 20.190475463867188 },
      ],
      [
        { y: 0, height: 44.9523811340332 },
        { y: 51.42856979370117, height: 11.047618865966797 },
      ],
    ] as const) {
      const near = [first, second].map((at, i): NativeElement => ({ ...el(48, 48), id: `n${i}`, frame: { x: 0, width: 48, ...at } }));
      assert.ok(!checkNativeA11y(tree(near, 'android'), img, { scale: SCALE }).violations.some((rule) => rule.id === 'native-target-size'));
    }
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
