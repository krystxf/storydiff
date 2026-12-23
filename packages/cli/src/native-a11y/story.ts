/* oxlint-disable typescript/no-unsafe-type-assertion */
// The accessibility checks of a capture pass, story by story: what the React Native capture script
// (actions/react-native/scripts/capture.ts) calls after each screenshot. It asks the app for the
// story's element tree (collect.ts), checks it against the screenshot (check.ts), and keeps track
// of why there are no results when the checks cannot run, so the CLI and the report can say so
// instead of showing "no issues".

import { checkNativeA11y, type NativeA11yResults } from './check.ts';
import { connectProbe, ProbeTimeout, type ProbeClient } from './collect.ts';
import type { Image } from './measure.ts';
import type { NativeTree } from './types.ts';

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

export type NativeA11yRun = {
  /** Results for the story on screen, or undefined when it could not be checked. */
  check(story: StoryCheck): Promise<NativeA11yResults | undefined>;
  status(): A11yStatus;
  close(): void;
};

export type RunOptions = {
  /** The Storybook channel server, http://127.0.0.1:<port>. */
  channel: string;
  platform: 'ios' | 'android';
  enabled: boolean;
  /** Screenshot pixels per point; else from the screenshot's width over the app's root view. */
  scale?: number;
  /** Screenshot pixels above the app's coordinates: Android's status bar, which its measureInWindow leaves out. */
  top?: number;
  log?: (line: string) => void;
  /** How long to wait for the app's answer, in ms. */
  timeoutMs?: number;
  /** Connects to the app (tests pass a fake). */
  connect?: (wsUrl: string) => Promise<ProbeClient>;
};

/** Stories in a row the app may leave unanswered before the checks stop for the pass. */
const UNANSWERED_LIMIT = 2;

const median = (xs: number[]): number => {
  const s = [...xs].sort((a, b) => a - b);
  return s.length ? Math.round(s[Math.floor(s.length / 2)]) : 0;
};

export function nativeA11yRun(opts: RunOptions): NativeA11yRun {
  const log = opts.log ?? ((line: string) => console.warn(line));
  const timeoutMs = opts.timeoutMs ?? 4000;
  let reason: string | undefined = opts.enabled ? undefined : A11Y_OFF_REASON;
  let client: Promise<ProbeClient> | null = null;
  let hasAnswered = false;
  let unanswered = 0;
  let stories = 0;
  const probeMs: number[] = [];
  const checkMs: number[] = [];

  const stop = (why: string): undefined => {
    reason = why;
    log(`  ! accessibility not checked: ${why}`);
    return undefined;
  };

  /** The story's tree; one retry when the app answered for the story before (a re-render in between). */
  const treeOf = async (probe: ProbeClient, storyId: string): Promise<NativeTree | null> => {
    for (let attempt = 0; attempt < 2; attempt++) {
      const tree = await probe.tree(timeoutMs);
      if (tree.storyId === storyId) return tree;
      await new Promise((resolve) => setTimeout(resolve, 300));
    }
    return null;
  };

  return {
    async check({ storyId, screenshot }) {
      if (reason) return undefined;
      let probe: ProbeClient;
      try {
        client ??= (opts.connect ?? connectProbe)(opts.channel.replace(/^http/, 'ws'));
        probe = await client;
      } catch (e) {
        return stop((e as Error).message);
      }
      const started = performance.now();
      let tree: NativeTree | null;
      try {
        tree = await treeOf(probe, storyId);
      } catch (e) {
        if (!(e instanceof ProbeTimeout)) {
          log(`  ! ${storyId}: accessibility not checked: ${(e as Error).message}`);
          return undefined;
        }
        if (!hasAnswered && ++unanswered >= UNANSWERED_LIMIT) return stop(PROBE_MISSING_REASON);
        log(`  ! ${storyId}: accessibility not checked: ${e.message}`);
        return undefined;
      }
      hasAnswered = true;
      unanswered = 0;
      if (!tree) {
        log(`  ! ${storyId}: accessibility not checked: the app answered for another story`);
        return undefined;
      }
      probeMs.push(performance.now() - started);
      const scale = opts.scale ?? (tree.window?.width ? Math.round((screenshot.width / tree.window.width) * 100) / 100 : undefined);
      if (!scale) {
        log(`  ! ${storyId}: accessibility not checked: the screenshot's scale is unknown`);
        return undefined;
      }
      const checkStart = performance.now();
      const results = checkNativeA11y(tree, screenshot, {
        scale,
        origin: { x: 0, y: (opts.top ?? 0) / scale },
        platformTarget: opts.platform,
      });
      checkMs.push(performance.now() - checkStart);
      stories++;
      return results;
    },
    status() {
      if (stories) return { checked: true, stories, ms: { probe: median(probeMs), check: median(checkMs) } };
      return { checked: false, reason: reason ?? 'No story could be checked.', stories: 0 };
    },
    close() {
      void client?.then(
        (c) => c.close(),
        () => {},
      );
    },
  };
}
