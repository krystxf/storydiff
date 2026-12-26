// Telling stories that look alike from an app that stopped rendering them. The React Native
// capture photographs the device screen, and the channel server says a story "rendered" as soon as
// Storybook's preview took the selection, even when the screen shows Expo Go's error page instead
// (React Native Storybook's renderToCanvas only hands the story to a view, if there is one). A
// crashed app then gives every story the same screenshot, which diffs as a visual change.
//
// The rule, per pass over the stories (one theme): when SAME_SCREEN_LIMIT stories in a row have
// byte-identical screenshots, ask the app for a story that is not one of them and see whether the
// screen changes. The story just before the run looked different, so it is asked: if the screen does
// not move for it either, the app is not rendering. A run at the start of the pass has no such
// story, so up to MAX_PROBES later ones are asked instead, of other titles first: any of them may
// look the same too. Two stories alike trigger no check, except at the end of the pass: no more
// follow that could show a crash at the last story or the one before, so whatever is there then is
// checked. A pass of at most SAME_SCREEN_LIMIT stories that all look alike only gets a warning:
// there is nothing else to ask.
//
// Dependency-free and pure: the capture (stories.ts) keeps the screenshots and does the asking.

/**
 * Stories in a row with identical screenshots before the capture checks that the app still renders.
 * Two alike are common (variants that differ off-screen or in behavior only), and checking costs one
 * story selection, so three.
 */
const SAME_SCREEN_LIMIT = 3;
/** How many stories that may look the same as well are asked before the app counts as stuck. */
const MAX_PROBES = 3;

/** Where the capture saves the screen it was stuck on, in its output folder. */
export const STUCK_SCREEN_FILE = 'stuck-screen.png';

/** What the check needs to know about a story. */
export type ScreenStory = { id: string; title: string; name: string };

export type SameScreenCheck =
  /** Nothing to check. */
  | { kind: 'ok' }
  /**
   * The `count` stories from `start` on look the same: select the stories `probes` (none of them in
   * the run) one after another, until the screen moves off their screenshot. If it does for none, the
   * app is stuck.
   */
  | { kind: 'probe'; start: number; count: number; probes: number[] }
  /** Every story of the pass looks the same, and there is no other story to ask: warn, do not fail. */
  | { kind: 'alike'; start: number; count: number };

/** The stories at the end of `frames` (one key per captured story, null for one that failed) with the same screenshot. */
export function trailingRun(frames: readonly (string | null)[]): { start: number; count: number } {
  const last = frames.length - 1;
  if (last < 0 || frames[last] === null) return { start: frames.length, count: 0 };
  let start = last;
  while (start > 0 && frames[start - 1] === frames[last]) start--;
  return { start, count: last - start + 1 };
}

/**
 * What to do after a story was captured.
 *
 * `frames` has one key per story of the pass captured so far, in order (equal keys: identical
 * screenshots; null: the story failed). `stories` is the whole pass. `checked` holds the start of
 * every run already found not to be stuck (or warned about), which is not checked again.
 */
export function sameScreenCheck(
  frames: readonly (string | null)[],
  stories: readonly ScreenStory[],
  checked: ReadonlySet<number>,
): SameScreenCheck {
  const { start, count } = trailingRun(frames);
  const isLast = frames.length === stories.length;
  if (count < (isLast ? 1 : SAME_SCREEN_LIMIT) || checked.has(start)) return { kind: 'ok' };
  const frame = frames[start];
  // The last story before the run that was captured and looked different.
  for (let i = start - 1; i >= 0; i--) {
    if (frames[i] !== null && frames[i] !== frame) return { kind: 'probe', start, count, probes: [i] };
  }
  // None: the run started the pass. Ask later stories, first one of each other component.
  const end = start + count;
  const titles = new Set(stories.slice(start, end).map((s) => s.title));
  const others: number[] = [];
  const rest: number[] = [];
  for (const [i, { title }] of stories.entries()) {
    if (i < end) continue;
    (titles.has(title) ? rest : others).push(i);
    titles.add(title);
  }
  const probes = [...others, ...rest].slice(0, MAX_PROBES);
  if (probes.length) return { kind: 'probe', start, count, probes };
  return count < SAME_SCREEN_LIMIT ? { kind: 'ok' } : { kind: 'alike', start, count };
}

/** "Button › Primary, Button › Secondary and 3 more" */
export function storyList(stories: readonly ScreenStory[], max = 4): string {
  const names = stories.map((s) => `${s.title} › ${s.name}`);
  if (names.length <= max) return names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names.at(-1)}` : (names[0] ?? '');
  return `${names.slice(0, max).join(', ')} and ${names.length - max} more`;
}

export type StuckScreen = {
  /** The stories that showed the same screen, in order. */
  stories: readonly ScreenStory[];
  platform: string;
  theme: string;
  /** Whether the app was reopened before it got stuck (again). */
  reopened: boolean;
  /** Where the screen was saved, and where Metro's output is. */
  screenFile: string;
  logFile: string;
};

/** The error of a capture that stopped because the app did not render the stories. */
export function stuckScreenMessage(s: StuckScreen): string {
  const reopened = s.reopened ? ', also after reopening the app' : '';
  return [
    s.stories.length === 1
      ? `The app did not render the last story: the ${s.platform} screen of ${storyList(s.stories)} (${s.theme}) did not change for another story${reopened}.`
      : `The app did not render the stories: the ${s.platform} screen stayed the same for ${s.stories.length} stories in a row ` +
        `(${storyList(s.stories)}; ${s.theme}) and did not change for another story either${reopened}.`,
    `It probably shows an error page (e.g. Expo Go's "Something went wrong"): see ${s.screenFile}.`,
    'This is not a visual change: the capture stopped without a result. Run it again; if it happens again, ' +
      `look for the app's error in ${s.logFile}.`,
  ].join('\n');
}

/**
 * Whether switching to another appearance changed nothing: every story captured in both has the same
 * screenshot in each. Not an error (an app can ignore the device appearance), but worth a warning.
 */
export function appearanceUnchanged(first: ReadonlyMap<string, string>, second: ReadonlyMap<string, string>): boolean {
  let compared = 0;
  for (const [id, frame] of second) {
    const before = first.get(id);
    if (before === undefined) continue;
    if (before !== frame) return false;
    compared++;
  }
  return compared > 0;
}
