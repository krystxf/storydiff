// The accessibility checks of a capture pass, story by story: what the React Native capture script
// (actions/react-native/scripts/stories.ts) calls after each screenshot. It asks the app for the
// story's element tree (collect.ts), checks the tree against the screenshot (check.ts), cuts that to
// the story, and keeps track of why there are no results when the checks cannot run, so the CLI and
// the report can say so instead of showing "no issues".

import * as Duration from 'effect/Duration';
import * as Effect from 'effect/Effect';
import * as Result from 'effect/Result';
import * as Scope from 'effect/Scope';

import { attempt } from '../runtime.ts';
import { checkNativeA11y } from './check.ts';
import { connectProbe, ProbeTimeout, type ProbeClient } from './collect.ts';
import type { Image } from './measure.ts';
import type { NativeTree, Stretch } from './types.ts';

/** What capture writes next to the manifest as a11y.json. */
type A11yStatus =
  | {
      checked: true;
      /** Stories (a story in one theme) with results. */
      stories: number;
      /** Median milliseconds per story: asking the app, and checking. */
      ms: { probe: number; check: number };
    }
  | {
      checked: false;
      /** Why no story was checked. */
      reason: string;
    };

export const A11Y_OFF_REASON = 'Accessibility checks were turned off.';
export const PROBE_MISSING_REASON =
  "The app did not answer storydiff's accessibility probe. Add storydiffA11y from storydiff-cli/react-native " +
  'to the decorators in .rnstorybook/preview (see the README).';

type StoryOnScreen = {
  storyId: string;
  /** The screenshot, decoded. */
  screenshot: Image;
};
type StoryCheck<E, R> = StoryOnScreen & {
  /** The next screenshot, once the screen has changed and settled again. */
  nextScreen: Effect.Effect<Image, E, R>;
};

type RunOptions = {
  /** The Storybook channel server, http://127.0.0.1:<port>. */
  channel: string;
  platform: 'ios' | 'android';
  enabled: boolean;
  /** Screenshot pixels per point; else from the screenshot's width over the app's root view. */
  scale?: number;
  /** Screenshot pixels above the app's coordinates: Android's status bar, which its measureInWindow leaves out. */
  top?: number;
};

/** Stories in a row the app may leave unanswered before the checks stop for the pass. */
const UNANSWERED_LIMIT = 2;

/** Milliseconds to wait for an app that has answered before: it is only slow, and the story fails without its answer. */
const PATIENCE = 20_000;

/** Points at each side of the screen that do not count as drawn: the screen's round corners reach into them. */
const CORNER = 8;
/**
 * Points kept above and below what the story draws, or up to twice as many: the cut moves in steps of
 * this, so that a story that starts a little higher does not move all the rest in the diff.
 */
const MARGIN = 32;

/** Pixels: a list without an end must not make a picture without one. The captures of iOS and Android apps have the same limit. */
const MAX_HEIGHT = 20_000;
/** Points at the top and at the bottom of the screen that a part of a long story is not taken from: the system's bars and the round corners are there. */
const BARS = 96;
/** Times a story is made higher before it counts as one that never ends: content of 110 % of its scroll view grows with it. */
const MAX_ROUNDS = 20;

type Rows = { top: number; bottom: number };

/**
 * The rows between `top` and `bottom` that something is drawn in, from the first to the last: all of
 * them when nothing is. What the last one looks like is the background.
 */
function drawnRows({ width, data }: Image, { top, bottom }: Rows, scale: number): Rows {
  const [side, margin] = [Math.round(CORNER * scale), Math.round(MARGIN * scale)];
  const row = (y: number) => data.subarray((y * width + side) * 4, ((y + 1) * width - side) * 4);
  const background = row(bottom - 1);
  const isEmpty = (y: number): boolean => Buffer.compare(row(y), background) === 0;
  let [first, end] = [top, bottom];
  while (first < end && isEmpty(first)) first++;
  if (first === end) return { top, bottom };
  while (isEmpty(end - 1)) end--;
  const cut = (empty: number): number => Math.max(0, Math.floor(empty / margin) - 1) * margin;
  return { top: top + cut(first - top), bottom: bottom - cut(bottom - end) };
}

/**
 * Whether two trees of a story differ in no more than where it is on the screen. An app that keeps
 * clear of the status bar itself moves its content once the story is under it.
 */
const isLaidOutAlike = (a: NativeTree, b: NativeTree): boolean => {
  const places = ({ area, elements }: NativeTree) => elements.map((e) => e.frame.y - (area?.y ?? 0));
  const others = places(b);
  return places(a).every((place, i) => Math.abs(place - (others[i] ?? Infinity)) < 1);
};

const median = (xs: number[]): number => {
  const s = [...xs].sort((a, b) => a - b);
  return Math.round(s[Math.floor(s.length / 2)] ?? 0);
};

/** The checks of one pass. They connect to the app at the first story, until the scope closes. */
export const nativeA11yRun = Effect.fnUntraced(function* (opts: RunOptions) {
  const connect = yield* Effect.cached(Scope.provide(connectProbe(opts.channel.replace(/^http/, 'ws')), yield* Effect.scope));
  /** Why the app is not asked any more. */
  let reason: string | undefined;
  let hasAnswered = false;
  let unanswered = 0;
  let stories = 0;
  const probeMs: number[] = [];
  const checkMs: number[] = [];

  const stop = (why: string): void => {
    reason = why;
    console.warn(`  ! the screenshots are of the whole screen, and accessibility is not checked: ${why}`);
  };
  const skip = (storyId: string, why: string): void => {
    console.warn(`  ! ${storyId}: the screenshot is of the whole screen, and accessibility is not checked: ${why}`);
  };

  /** The story's tree; one retry when the app answered for the story before (a re-render in between). */
  const treeOf = Effect.fnUntraced(function* (probe: ProbeClient, storyId: string, stretch?: Stretch) {
    for (let i = 0; i < 2; i++) {
      const tree = yield* probe.tree(stretch, hasAnswered ? PATIENCE : undefined);
      hasAnswered = true;
      if (tree.storyId === storyId) return tree;
      yield* Effect.sleep('300 millis');
    }
    return yield* new ProbeTimeout({ message: 'the app answered for another story' });
  });

  /** The tree of the story on screen, and the pixels per point; undefined when the app does not say. */
  const ask = Effect.fnUntraced(function* ({ storyId, screenshot }: StoryOnScreen) {
    if (reason) return;
    const probe = yield* Effect.result(connect);
    if (Result.isFailure(probe)) return stop(probe.failure.message);
    const answer = yield* Effect.result(Effect.timed(treeOf(probe.success, storyId)));
    if (Result.isFailure(answer)) {
      const { failure } = answer;
      const isLate = failure._tag === 'ProbeTimeout';
      // The other side of the comparison has this story cut, so the whole screen would show as a change.
      if (isLate && hasAnswered) return yield* failure;
      if (isLate && ++unanswered >= UNANSWERED_LIMIT) return stop(PROBE_MISSING_REASON);
      return skip(storyId, failure.message);
    }
    const [asking, tree] = answer.success;
    probeMs.push(Duration.toMillis(asking));
    const scale = opts.scale ?? (tree.window?.width ? screenshot.width / tree.window.width : undefined);
    if (!scale) return skip(storyId, "the screenshot's scale is unknown");
    return { probe: probe.success, tree, scale };
  });

  /**
   * A story that scrolls, as one image: laid out as high as all its content, and moved up a part at a
   * time. So a header, a tab bar or a sticky title is in it once, which it is not when a list is
   * scrolled. Undefined when there is no such image: the story then stays as it is on the screen.
   */
  const longScreenshot = Effect.fnUntraced(function* <E, R>(
    { storyId, screenshot, nextScreen }: StoryCheck<E, R>,
    { probe, tree: first, scale }: { probe: ProbeClient; tree: NativeTree; scale: number },
  ) {
    const { area } = first;
    let tree = first;
    /** How much more there is than the scroll view shows. */
    const missing = ({ scroll }: NativeTree): number => (scroll ? scroll.content - scroll.height : 0);
    if (!area || missing(first) < 1) return;
    const layOut = (height: number, shift: number) => treeOf(probe, storyId, { height, shift });
    const top = opts.top ?? 0;
    const bars = Math.round(BARS * scale);
    const part = screenshot.height - 2 * bars;
    /** Moves the part that starts at this row right below the bars. */
    const shiftFor = (row: number): number => (bars - row - top) / scale - area.y;
    let isPhotographed = false;

    const photograph = Effect.gen(function* () {
      let { height } = area;
      // A list renders more rows once it is higher, a few at a time: it is done when it asks for no more twice.
      for (let round = 0, done = 0; done < 2; round++) {
        const more = missing(tree);
        if (more < 1) done++;
        else [done, height] = [0, height + more];
        if (round === MAX_ROUNDS || height * scale > MAX_HEIGHT) return;
        const before = tree.scroll?.height ?? 0;
        tree = yield* layOut(height, shiftFor(0));
        const isFixed = more >= 1 && (tree.scroll?.height ?? 0) <= before;
        if (isFixed) return;
        yield* Effect.sleep('300 millis');
      }

      const { width } = screenshot;
      const rows = Math.round(height * scale);
      const data = new Uint8Array(rows * width * 4);
      for (let row = 0; row < rows; row += part) {
        yield* layOut(height, shiftFor(row));
        const { data: screen } = yield* nextScreen;
        isPhotographed = true;
        const now = yield* treeOf(probe, storyId);
        // Rows that a list gets this late would not be in the picture.
        if (!isLaidOutAlike(tree, now) || missing(now) >= 1) return;
        data.set(screen.subarray(bars * width * 4, (bars + Math.min(part, rows - row)) * width * 4), row * width * 4);
      }
      return { image: { width, height: rows, data }, tree, top: top - bars };
    });

    const restore = layOut(0, 0);
    const long = yield* Effect.tapError(photograph, () => Effect.ignore(restore));
    yield* restore;
    if (isPhotographed) yield* nextScreen;
    return long;
  });

  /**
   * The screenshot cut to the story on screen, with its results; as it is, without results, when the
   * app has not answered for any story yet. It fails when the app did, and does not for this one.
   */
  const check = Effect.fnUntraced(function* <E, R>(story: StoryCheck<E, R>) {
    let { screenshot } = story;
    const answer = yield* ask(story);
    if (!answer) return { screenshot };
    const { scale } = answer;
    const { image, tree, top } = (yield* longScreenshot(story, answer)) ?? { image: screenshot, tree: answer.tree, top: opts.top ?? 0 };
    screenshot = image;
    let cutAbove = 0;
    if (tree.area) {
      const { width, height, data } = screenshot;
      const at = (y: number): number => Math.min(height, Math.max(0, Math.round(y * scale + top)));
      const area = { top: at(tree.area.y), bottom: at(tree.area.y + tree.area.height) };
      if (area.bottom > area.top) {
        const rows = drawnRows(screenshot, area, scale);
        screenshot = { width, height: rows.bottom - rows.top, data: data.subarray(rows.top * width * 4, rows.bottom * width * 4) };
        cutAbove = rows.top;
      }
    }
    if (!opts.enabled) return { screenshot };
    // On all of the image: a text in the color of the background can be in the part that is cut off.
    const [checking, results] = yield* Effect.timed(
      attempt(() => checkNativeA11y(tree, image, { scale, origin: { x: 0, y: top / scale }, platformTarget: opts.platform })),
    );
    for (const { nodes } of [...results.violations, ...results.incomplete]) for (const { rect } of nodes) rect.y -= cutAbove;
    checkMs.push(Duration.toMillis(checking));
    stories++;
    return { screenshot, results };
  });

  const status = (): A11yStatus => {
    if (stories) return { checked: true, stories, ms: { probe: median(probeMs), check: median(checkMs) } };
    return { checked: false, reason: opts.enabled ? (reason ?? 'No story could be checked.') : A11Y_OFF_REASON };
  };
  return { check, status };
});
