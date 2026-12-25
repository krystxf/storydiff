// Opens a story, and waits until it has loaded and rendered and stands still.

import * as Effect from 'effect/Effect';
import { errors, type Page, type Request } from 'playwright';

import { Failure } from '../runtime.ts';
import { browserCall } from './browser.ts';

// How long a story may take, in ms.
const PAGE_TIMEOUT = 30_000; // its HTML and scripts
const RENDER_TIMEOUT = 15_000; // Storybook's root, and then its word that the story rendered
const NETWORK_TIMEOUT = 30_000; // after that, until nothing was loading for half a second
export const LATE_TIMEOUT = 10_000; // after that, for the fonts, and for the files of the snapshot: most are there by now
const POLLING_AFTER = 5_000; // into that wait: from when on requests that only repeat do not count
const POLLS = 3; // a request that was answered this often is a poll

/** Runs inside the story page: whether Storybook says the story finished rendering (its play function included). */
function storyRendered(): boolean {
  const get = (from: unknown, name: string): unknown => (typeof from === 'object' && from !== null ? Reflect.get(from, name) : undefined);
  const preview = get(window, '__STORYBOOK_PREVIEW__');
  if (!preview) return document.readyState === 'complete'; // not a Storybook build that has it: the other waits are all there is
  const phase = get(get(preview, 'currentRender'), 'phase');
  return typeof phase === 'string' && ['completed', 'afterEach', 'finished', 'errored', 'aborted'].includes(phase);
}

/**
 * Runs inside the story page. The browser stops each SVG animation before it starts (BLINK_SETTINGS), and an icon that
 * draws itself in is empty then: gives its elements what an animation that ends and stays would leave them with.
 */
function endSvgAnimations(): void {
  const roots: ParentNode[] = [document];
  for (const root of roots) {
    for (const { shadowRoot } of root.querySelectorAll('*')) if (shadowRoot) roots.push(shadowRoot);
    // A <set> without a duration or an end stays too.
    const ending =
      ':is(animate, animateTransform, set)[fill="freeze"]:not([repeatCount="indefinite"], [additive="sum"]), set:not([dur], [end])';
    for (const animation of root.querySelectorAll<SVGAnimationElement>(ending)) {
      const [name, type, values, to] = ['attributeName', 'type', 'values', 'to'].map((attr) => animation.getAttribute(attr));
      const last = (values ?? to ?? '').split(';').findLast((value) => value.trim());
      if (!name || !last) continue;
      try {
        animation.getStartTime();
      } catch {
        continue; // it waits for a click
      }
      const isTransform = animation.localName === 'animateTransform';
      animation.targetElement?.setAttribute(name, isTransform ? `${type ?? 'translate'}(${last})` : last);
      // The start can be in the CSS, which goes before an attribute, but not before an animation, unless of the transform.
      if (!isTransform) animation.targetElement?.style.setProperty(name, last);
    }
  }
}

/** Follows what a page loads from now on. */
function followRequests(page: Page) {
  const open = new Set<Request>();
  const answered = new Map<string, number>();
  let last = Date.now();
  const idOf = (request: Request): string => `${request.method()} ${request.url()} ${request.postData() ?? ''}`;
  /** Whether a request says nothing about the story being ready: one more poll, or a stream of events, which never ends. */
  const isRepeated = (request: Request): boolean => request.resourceType() === 'eventsource' || (answered.get(idOf(request)) ?? 0) >= POLLS;
  const onRequest = (request: Request): void => {
    open.add(request);
    if (!isRepeated(request)) last = Date.now();
  };
  const onEnd = (request: Request): void => {
    if (!open.delete(request)) return; // of the story before
    if (!isRepeated(request)) last = Date.now();
    answered.set(idOf(request), (answered.get(idOf(request)) ?? 0) + 1);
  };
  page.on('request', onRequest).on('requestfinished', onEnd).on('requestfailed', onEnd);
  return {
    pending: () => [...open].find((request) => !isRepeated(request)),
    isQuiet: () => ![...open].some((request) => !isRepeated(request)) && Date.now() - last > 500,
    stop: () => void page.off('request', onRequest).off('requestfinished', onEnd).off('requestfailed', onEnd),
  };
}

/** Wait for `ready`, and name what was waited for when it takes too long (Playwright's own message is about its call). */
const waitFor = (what: string, ms: number, ready: () => Promise<unknown>) =>
  Effect.mapError(browserCall(ready), (e) =>
    e.cause instanceof errors.TimeoutError ? new Failure({ message: `Waited ${ms / 1000} seconds for ${what}`, cause: e.cause }) : e,
  );

/**
 * Wait until the story has loaded. A quiet network is the sign of that, but a story that polls never
 * has one: after a while requests that only repeat do not count. Gives what was still loading when
 * the time was over, or null.
 */
const loaded = (page: Page, requests: ReturnType<typeof followRequests>) => {
  const quiet = browserCall(() => page.waitForLoadState('networkidle', { timeout: NETWORK_TIMEOUT })).pipe(
    Effect.as(null),
    Effect.orElseSucceed(() => requests.pending()?.url() ?? 'one request after the other'),
  );
  const quietButForPolls = Effect.gen(function* () {
    yield* Effect.sleep(POLLING_AFTER);
    while (!requests.isQuiet()) yield* Effect.sleep(50);
    return null;
  });
  return Effect.raceFirst(quiet, quietButForPolls);
};

/** Open a story and wait until it stands still. Gives what it was still loading when that took too long, or null. */
export const settle = Effect.fnUntraced(function* (page: Page, url: string) {
  const requests = yield* Effect.acquireRelease(
    Effect.sync(() => followRequests(page)),
    ({ stop }) => Effect.sync(stop),
  );
  yield* waitFor("the story's page", PAGE_TIMEOUT, () => page.goto(url, { waitUntil: 'domcontentloaded', timeout: PAGE_TIMEOUT }));
  yield* waitFor("Storybook's root element (#storybook-root)", RENDER_TIMEOUT, () =>
    page.waitForSelector('#storybook-root', { state: 'attached', timeout: RENDER_TIMEOUT }),
  );
  // Storybook's own signal, where the build has it; a story that never gives it is captured as it is.
  const rendered = Effect.isSuccess(browserCall(() => page.waitForFunction(storyRendered, undefined, { timeout: RENDER_TIMEOUT })));
  yield* rendered;
  let loading = yield* loaded(page, requests);
  // What comes next has no limit of its own, and a page in an endless loop never answers it.
  yield* waitFor("the story's page to answer", RENDER_TIMEOUT, () =>
    page.waitForSelector('html', { state: 'attached', timeout: RENDER_TIMEOUT }),
  );
  // Kill animations/transitions and the blinking caret for stable pixels.
  yield* browserCall(() =>
    page.addStyleTag({
      content:
        '*,*::before,*::after{animation:none!important;transition:none!important;animation-duration:0s!important;caret-color:transparent!important}',
    }),
  );
  // Again: it can have rendered since, and what loaded in between can have rendered it anew.
  if (!(yield* rendered)) loading ??= 'the story itself, or its play function';
  // Never ready while an image is loading, and the screenshot waits for them too: give up on what does not come.
  const timeout = loading ? LATE_TIMEOUT : NETWORK_TIMEOUT;
  const fonts = browserCall(() => page.waitForFunction(() => document.fonts.ready.then(() => true), undefined, { timeout }));
  if (!(yield* Effect.isSuccess(fonts))) {
    loading ??= requests.pending()?.url() ?? 'its fonts'; // before the stop, which ends the request
    yield* Effect.ignore(browserCall(() => page.evaluate(() => window.stop())));
  }
  yield* browserCall(() => page.evaluate(endSvgAnimations));
  yield* Effect.sleep(150);
  return loading;
}, Effect.scoped);
