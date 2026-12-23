// The stage's zoom stops and the limits on moving a story.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
  ACTUAL_SIZE,
  clampAxis,
  formatZoom,
  getBaseView,
  getFitZoom,
  getNextStop,
  getPad,
  getScrollGeometry,
  getStops,
  getThumb,
  getZoomedView,
  isFitOffered,
  zoomAround,
} from '../src/lib/zoom.ts';

const PANE = { w: 1000, h: 600 };
const SMALL = { pane: PANE, canvas: { w: 400, h: 300 } };
const WIDE = { pane: PANE, canvas: { w: 1840, h: 300 } };

describe('zoom', () => {
  it('offers Fit only for a story larger than the pane', () => {
    assert.equal(isFitOffered(SMALL), false);
    assert.deepEqual(getStops(SMALL), [1, 2, 4]);
    assert.equal(isFitOffered(WIDE), true);
    // 1000 px less a 40 px margin on each side, for 1840 px.
    assert.equal(getFitZoom(WIDE), 0.5);
    assert.deepEqual(getStops(WIDE), [0.5, 1, 2, 4]);
  });

  it('steps through the stops, and stops at the ends', () => {
    assert.equal(getNextStop(WIDE, { zoom: 0.5, direction: 1 }), 1);
    assert.equal(getNextStop(WIDE, { zoom: 1, direction: -1 }), 0.5);
    assert.equal(getNextStop(WIDE, { zoom: 0.5, direction: -1 }), null);
    assert.equal(getNextStop(SMALL, { zoom: 4, direction: 1 }), null);
    assert.equal(getNextStop(SMALL, { zoom: 1.5, direction: -1 }), 1, 'from between two stops');
  });

  it('says Fit at the Fit stop', () => {
    assert.equal(formatZoom(WIDE, 0.5), 'Fit');
    assert.equal(formatZoom(WIDE, 1), '100%');
    assert.equal(formatZoom(SMALL, 1), '100%');
    assert.equal(formatZoom(SMALL, 2), '200%');
  });

  it('keeps a story that fits centred, and one that does not within its margins', () => {
    assert.equal(getPad(1000), 40);
    assert.equal(getPad(300), 18);
    assert.deepEqual(clampAxis({ at: -500, size: 400, room: 1000, pad: 40 }), { at: 300, isPannable: false });
    assert.deepEqual(clampAxis({ at: 200, size: 2000, room: 1000, pad: 40 }), { at: 40, isPannable: true });
    assert.deepEqual(clampAxis({ at: -5000, size: 2000, room: 1000, pad: 40 }), { at: -1040, isPannable: true });
  });

  it('zooms around a point, which stays where it is', () => {
    const at = zoomAround({ at: { x: 100, y: 50 }, from: 1, to: 2, around: { x: 300, y: 250 } });
    assert.deepEqual(at, { x: -100, y: -150 });
  });

  it('goes back to Fit when the pane changes, if it was zoomed out to the Fit stop', () => {
    const { zoom, isAtFit } = getZoomedView(ACTUAL_SIZE, WIDE, { next: 0.1 });
    assert.deepEqual({ zoom, isAtFit }, { zoom: 0.5, isAtFit: true }); // no further out than Fit
    assert.equal(getZoomedView(ACTUAL_SIZE, WIDE, { next: 0.8 }).isAtFit, false);
    assert.equal(getBaseView(WIDE, true).zoom, 0.5);
    assert.equal(getBaseView(WIDE, false).zoom, 1);
    assert.equal(getBaseView(SMALL, true).zoom, 1, 'the story fits at 100%');
  });

  it('sizes and places the scrollbar thumb for where the story is', () => {
    const geometry = getScrollGeometry({ room: 1000, canvasSize: 1000, zoom: 2, pad: 40 });
    assert.deepEqual(geometry, { pad: 40, room: 1000, size: 2000, range: 1080 });
    assert.deepEqual(getThumb(geometry, { track: 500, at: 40 }), { length: (500 * 1000) / 2080, offset: 0 });
    const end = getThumb(geometry, { track: 500, at: -1040 });
    assert.equal(end.offset, 500 - end.length);
    assert.equal(
      getThumb(getScrollGeometry({ room: 100, canvasSize: 10000, zoom: 4, pad: 6 }), { track: 100, at: 0 }).length,
      28,
      'never shorter than 28 px',
    );
  });
});
