// The accessibility checks of a capture pass, story by story: what the React Native capture script
// (actions/react-native/scripts/capture.ts) calls after each screenshot. It asks the app for the
// story's element tree (collect.ts), checks it against the screenshot (check.ts), and keeps track
// of why there are no results when the checks cannot run, so the CLI and the report can say so
// instead of showing "no issues".

import * as Duration from 'effect/Duration';
import * as Effect from 'effect/Effect';
import * as Result from 'effect/Result';
import * as Scope from 'effect/Scope';

import { attempt, Failure } from '../runtime.ts';
import { checkNativeA11y } from './check.ts';
import { connectProbe, type ProbeClient } from './collect.ts';
import type { Image } from './measure.ts';

/** What capture writes next to the manifest as a11y.json. */
type A11yStatus = {
  checked: boolean;
  /** Why no story was checked. */
  reason?: string;
  /** Stories (a story in one theme) with results. */
  stories: number;
  /** Median milliseconds per story: asking the app, and checking. */
  ms?: { probe: number; check: number };
};

export const A11Y_OFF_REASON = 'Accessibility checks were turned off.';
export const PROBE_MISSING_REASON =
  "The app did not answer storydiff's accessibility probe. Add storydiffA11y from storydiff-cli/react-native " +
  'to the decorators in .rnstorybook/preview (see the README).';

type StoryCheck = {
  storyId: string;
  /** The screenshot, decoded. */
  screenshot: Image;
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

const median = (xs: number[]): number => {
  const s = [...xs].sort((a, b) => a - b);
  return s.length ? Math.round(s[Math.floor(s.length / 2)]) : 0;
};

/** The checks of one pass. They connect to the app at the first story, until the scope closes. */
export const nativeA11yRun = Effect.fnUntraced(function* (opts: RunOptions) {
  const connect = yield* Effect.cached(Scope.provide(connectProbe(opts.channel.replace(/^http/, 'ws')), yield* Effect.scope));
  let reason: string | undefined = opts.enabled ? undefined : A11Y_OFF_REASON;
  let hasAnswered = false;
  let unanswered = 0;
  let stories = 0;
  const probeMs: number[] = [];
  const checkMs: number[] = [];

  const stop = (why: string): undefined => {
    reason = why;
    console.warn(`  ! accessibility not checked: ${why}`);
  };
  const skip = (storyId: string, why: string): undefined => {
    console.warn(`  ! ${storyId}: accessibility not checked: ${why}`);
  };

  /** The story's tree; one retry when the app answered for the story before (a re-render in between). */
  const treeOf = Effect.fnUntraced(function* (probe: ProbeClient, storyId: string) {
    for (let i = 0; i < 2; i++) {
      const tree = yield* probe.tree();
      hasAnswered = true;
      if (tree.storyId === storyId) return tree;
      yield* Effect.sleep('300 millis');
    }
    return yield* new Failure({ message: 'the app answered for another story' });
  });

  /** Results for the story on screen, or undefined when it could not be checked. */
  const check = Effect.fnUntraced(function* ({ storyId, screenshot }: StoryCheck) {
    if (reason) return undefined;
    const probe = yield* Effect.result(connect);
    if (Result.isFailure(probe)) return stop(probe.failure.message);
    const answer = yield* Effect.result(Effect.timed(treeOf(probe.success, storyId)));
    if (Result.isFailure(answer)) {
      const { _tag, message } = answer.failure;
      if (_tag === 'ProbeTimeout' && !hasAnswered && ++unanswered >= UNANSWERED_LIMIT) return stop(PROBE_MISSING_REASON);
      return skip(storyId, message);
    }
    const [asking, tree] = answer.success;
    probeMs.push(Duration.toMillis(asking));
    const scale = opts.scale ?? (tree.window?.width ? Math.round((screenshot.width / tree.window.width) * 100) / 100 : undefined);
    if (!scale) return skip(storyId, "the screenshot's scale is unknown");
    const [checking, results] = yield* Effect.timed(
      attempt(() =>
        checkNativeA11y(tree, screenshot, { scale, origin: { x: 0, y: (opts.top ?? 0) / scale }, platformTarget: opts.platform }),
      ),
    );
    checkMs.push(Duration.toMillis(checking));
    stories++;
    return results;
  });

  const status = (): A11yStatus => {
    if (stories) return { checked: true, stories, ms: { probe: median(probeMs), check: median(checkMs) } };
    return { checked: false, reason: reason ?? 'No story could be checked.', stories: 0 };
  };
  return { check, status };
});
