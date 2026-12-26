// The screenshots of the device's screen: when a story has settled on it, and which are the same.

import crypto from 'node:crypto';

import * as Effect from 'effect/Effect';
import * as Schedule from 'effect/Schedule';
import { PNG } from 'pngjs';

import { attempt } from '../../runtime.ts';
import type { Driver } from './driver.ts';

/** How long to wait for the screen to move off the previous story (two stories may look alike). */
const CHANGE_TIMEOUT_MS = Number(process.env.STORYDIFF_CHANGE_TIMEOUT_MS) || 6000;

export const isSameFrame = (a: Uint8Array, b: Uint8Array): boolean => Buffer.compare(a, b) === 0;
/** A short key of a screenshot: equal for byte-identical ones. */
export const frameKey = (png: Uint8Array): string => crypto.createHash('sha1').update(png).digest('hex');

export const decodePng = (bytes: Uint8Array) => attempt(() => PNG.sync.read(Buffer.from(bytes)));

export function encodePng({ width, height, data }: Pick<PNG, 'width' | 'height'> & { data: Uint8Array }): Buffer {
  const png = new PNG({ width, height });
  png.data.set(data);
  return PNG.sync.write(png);
}

/**
 * Capture the selected story once it is on screen and settled. The app reports a story rendered
 * before the device has necessarily painted it (a slow CI simulator showed the previous story for
 * two whole frames), so first wait for the screen to differ from the previous story's capture,
 * then until two consecutive frames match, so late images and animations have settled too.
 */
export const storyScreenshot = Effect.fnUntraced(function* (device: Driver, previous: Uint8Array | null) {
  yield* Effect.sleep('200 millis');
  let frame = yield* Effect.repeat(device.screenshot, {
    until: (png) => !previous || !isSameFrame(png, previous),
    schedule: Schedule.spaced('300 millis').pipe(Schedule.upTo({ duration: CHANGE_TIMEOUT_MS })),
  });
  for (let i = 0; i < 10; i++) {
    yield* Effect.sleep('300 millis');
    const next = yield* device.screenshot;
    if (isSameFrame(next, frame)) return next;
    frame = next;
  }
  console.warn('  ! screen never settled; keeping the last frame');
  return frame;
});
