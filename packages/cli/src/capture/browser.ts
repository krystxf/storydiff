// The browser of a capture, and the page of each story in it.

import { stripVTControlCharacters } from 'node:util';

import * as Effect from 'effect/Effect';
import { chromium, type Browser, type Page } from 'playwright';

import { messageOf } from '../errors.ts';
import { Failure, stopSignal } from '../runtime.ts';

/** One of Playwright's calls. Its messages have colors for a terminal. */
export const browserCall = <A>(call: () => Promise<A>) =>
  Effect.tryPromise({ try: call, catch: (cause) => new Failure({ message: stripVTControlCharacters(messageOf(cause)), cause }) });

/** What a file of in-page/ exports: functions, and numbers. Each is the same again when a page reads its source. */
type PageCode = Record<string, number | ((...args: never[]) => unknown)>;

/**
 * Runs `run` in the page, together with everything that its file exports (`code`): Playwright sends the source of one
 * function alone, which could not use the others.
 */
export const runInPage = <A, R>(page: Page, code: PageCode, run: (arg: A) => R, arg: A) => {
  const source = Object.entries(code).map(([name, value]) => `const ${name} = ${String(value)};`);
  return browserCall(() => page.evaluate<Awaited<R>>(`(() => {\n${source.join('\n')}\nreturn ${run.name}(${JSON.stringify(arg)});\n})()`));
};

/**
 * Stops what CSS cannot: the animations in an SVG, and moving images, wherever they are and whenever they appear. The
 * rest is what Playwright passes, so that a page has a mouse: of two --blink-settings, Chromium takes the last.
 */
const BLINK_SETTINGS =
  '--blink-settings=imageAnimationPolicy=2,primaryHoverType=2,availableHoverTypes=2,primaryPointerType=4,availablePointerTypes=4';

/** Less than the CLI waits for this process before it kills it. */
const CLOSE_TIMEOUT = '4 seconds';

/** The browser, until the scope closes. */
export const openBrowser = Effect.gen(function* () {
  // The scope has it before it runs: a browser that is only starting has a temporary profile already, which its
  // close() removes. Ctrl+C is ours: Playwright would close the browser, and each story that is left would fail.
  const launching = yield* Effect.acquireRelease(
    Effect.sync(() => ({
      browser: chromium.launch({ args: [BLINK_SETTINGS], handleSIGINT: false, handleSIGTERM: false, handleSIGHUP: false }),
    })),
    ({ browser }) => browserCall(async () => (await browser).close()).pipe(Effect.timeout(CLOSE_TIMEOUT), Effect.ignore),
  );
  return yield* browserCall(() => launching.browser);
});

const VIEWPORT = { width: 1280, height: 900 };
/**
 * What time it is in every story when its page opens, so that one that shows the date is the same in each capture. In the
 * future: the browser goes by the real date, and drops a cookie at once whose `expires` has passed.
 */
const START_TIME = '2030-01-01T12:00:00Z';

/**
 * Runs in the story page, before its scripts: the date is `start`, and the clock runs on from there; Math.random() gives
 * the same numbers in every capture. Not with Playwright's clock: it replaces the timers and performance too, and its
 * Date cannot be extended.
 */
function pinDateAndRandom(start: string): void {
  const now = Date.now;
  const offset = Date.parse(start) - now();
  Date.now = () => now() + offset;
  globalThis.Date = new Proxy(Date, {
    construct: (real, args: [] | [number], made: DateConstructor) =>
      Reflect.construct<[number], Date>(real, args.length === 0 ? [real.now()] : args, made),
    apply: (real) => new real(real.now()).toString(),
  });
  Date.prototype.constructor = Date; // the Proxy: some libraries tell a date by it

  let seed = 20240101;
  Math.random = () => {
    seed = (seed * 16807) % 2147483647;
    return seed / 2147483647;
  };
}

/**
 * A page in a browser profile of its own, until the scope closes: a story must not see what an earlier one saved
 * (localStorage, cookies, IndexedDB…), nor get a page that froze or crashed. Chromium also lays text out a little
 * differently in a page that had a screenshot beyond the window.
 */
export const openPage = Effect.fnUntraced(function* (browser: Browser) {
  const context = yield* Effect.acquireRelease(
    browserCall(() => browser.newContext({ viewport: VIEWPORT, deviceScaleFactor: 2, reducedMotion: 'reduce', timezoneId: 'UTC' })),
    // Not when the run is stopped: the browser closes then, with all its pages.
    (opened) => (stopSignal() ? Effect.void : browserCall(() => opened.close()).pipe(Effect.timeout(CLOSE_TIMEOUT), Effect.ignore)),
    { interruptible: true }, // or the story's time limit could not end it
  );
  yield* browserCall(() => context.addInitScript(pinDateAndRandom, START_TIME));
  return yield* browserCall(() => context.newPage());
});
