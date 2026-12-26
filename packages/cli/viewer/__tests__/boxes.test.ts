// The outlines of React Native issues: each element's rectangle on the screenshot (in its pixels)
// becomes a box on the canvas (in CSS pixels, which the viewport moves and zooms).

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import type { A11yNode } from '@storydiff/report-data';

import { getBoxes, getItemBoxes } from '../src/features/a11y/utils/boxes.ts';
import type { Item } from '../src/lib/model.ts';

const node = (rect?: A11yNode['rect']): A11yNode => ({
  target: ['Story > RCTView'],
  html: '<RCTView />',
  failureSummary: '',
  ...(rect && { rect }),
});
const item = (status: Item['status'], nodes: A11yNode[]): Item => ({
  key: 'k',
  id: 'k',
  title: 'Button',
  name: 'Primary',
  theme: 'light',
  status,
  a11y: {
    violations: [{ id: 'native-touchable-name', impact: 'critical', help: '', helpUrl: '', nodes }],
    incomplete: [
      { id: 'native-text-contrast', impact: 'serious', help: '', helpUrl: '', nodes: [node({ x: 0, y: 0, width: 30, height: 30 })] },
    ],
    newViolations: [],
    newNodes: 0,
  },
});

describe('React Native issue boxes', () => {
  it("turn screenshot pixels into canvas pixels at the report's scale", () => {
    const n = node({ x: 120, y: 261, width: 144, height: 132 });
    assert.deepEqual(getBoxes([n], 3), [{ node: n, left: 40, top: 87, width: 48, height: 44 }]);
    assert.deepEqual(
      getBoxes([n], 2).map(({ left, top, width, height }) => [left, top, width, height]),
      [[60, 130.5, 72, 66]],
    );
  });

  it("leave out elements without a rectangle (axe's) or with an empty one", () => {
    assert.deepEqual(getBoxes([node(), node({ x: 1, y: 1, width: 0, height: 10 })], 3), []);
    assert.deepEqual(getBoxes([node({ x: 1, y: 1, width: 3, height: 3 })], 0), [], 'no scale, no boxes');
  });

  it('outline the violations of a story, not what needs review', () => {
    const boxes = getItemBoxes(
      item('changed', [node({ x: 3, y: 6, width: 9, height: 12 }), node({ x: 30, y: 0, width: 3, height: 3 })]),
      3,
    );
    assert.deepEqual(
      boxes.map(({ left, top, width, height }) => [left, top, width, height]),
      [
        [1, 2, 3, 4],
        [10, 0, 1, 1],
      ],
    );
    assert.deepEqual(getItemBoxes(null, 3), []);
  });
});
