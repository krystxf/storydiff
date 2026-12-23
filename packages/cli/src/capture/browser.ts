// The browser of a capture, and the page of each story in it.

import { stripVTControlCharacters } from 'node:util';

import * as Effect from 'effect/Effect';
import { chromium, type Browser } from 'playwright';

import { messageOf } from '../errors.ts';
import { Failure, stopSignal } from '../runtime.ts';

/** One of Playwright's calls. Its messages have colors for a terminal. */
export const browserCall = <A>(call: () => Promise<A>) =>
  Effect.tryPromise({ try: call, catch: (cause) => new Failure({ message: stripVTControlCharacters(messageOf(cause)), cause }) });

/** Less than the CLI waits for this process before it kills it. */
const CLOSE_TIMEOUT = '4 seconds';

/** The browser, until the scope closes. */
export const openBrowser = Effect.gen(function* () {
  // The scope has it before it runs: a browser that is only starting has a temporary profile already, which its
  // close() removes. Ctrl+C is ours: Playwright would close the browser, and each story that is left would fail.
  const launching = yield* Effect.acquireRelease(
    Effect.sync(() => ({ browser: chromium.launch({ handleSIGINT: false, handleSIGTERM: false, handleSIGHUP: false }) })),
    ({ browser }) => browserCall(async () => (await browser).close()).pipe(Effect.timeout(CLOSE_TIMEOUT), Effect.ignore),
  );
  return yield* browserCall(() => launching.browser);
});

const VIEWPORT = { width: 1280, height: 900 };

/**
 * A page in a browser profile of its own, until the scope closes: a story must not see what an earlier one saved
 * (localStorage, cookies, IndexedDB…), nor get a page that froze or crashed. Chromium also lays text out a little
 * differently in a page that had a screenshot beyond the window.
 */
export const openPage = Effect.fnUntraced(function* (browser: Browser) {
  const context = yield* Effect.acquireRelease(
    browserCall(() => browser.newContext({ viewport: VIEWPORT, deviceScaleFactor: 2, reducedMotion: 'reduce' })),
    // Not when the run is stopped: the browser closes then, with all its pages.
    (opened) => (stopSignal() ? Effect.void : browserCall(() => opened.close()).pipe(Effect.timeout(CLOSE_TIMEOUT), Effect.ignore)),
    { interruptible: true }, // or the story's time limit could not end it
  );
  return yield* browserCall(() => context.newPage());
});
