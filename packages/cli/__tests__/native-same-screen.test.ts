import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  appearanceUnchanged,
  sameScreenCheck,
  storyList,
  stuckScreenMessage,
  trailingRun,
  type SameScreenCheck,
  type ScreenStory,
} from '../src/native/react-native/same-screen.ts';

const stories = (spec: string): ScreenStory[] =>
  spec.split(' ').map((s) => {
    const [title = '', name = ''] = s.split('/');
    return { id: `${title}--${name}`.toLowerCase(), title, name };
  });
const PASS = stories('Avatar/Small Avatar/Large Button/Primary Button/Secondary Button/Ghost Card/Default');

/** The checks a pass would run, story after story, for these screenshots (one letter each, '-' failed). */
function checks(frames: string, pass = PASS, checked = new Set<number>()): SameScreenCheck[] {
  const keys = Array.from(frames, (f) => (f === '-' ? null : f));
  return keys.map((_, i) => sameScreenCheck(keys.slice(0, i + 1), pass, checked));
}
const fired = (list: SameScreenCheck[]) => list.map((c, i) => (c.kind === 'ok' ? null : { at: i, ...c })).filter(Boolean);

test('trailingRun: the stories at the end with the same screenshot', () => {
  assert.deepEqual(trailingRun([]), { start: 0, count: 0 });
  assert.deepEqual(trailingRun(['a', 'b', 'b']), { start: 1, count: 2 });
  assert.deepEqual(trailingRun(['b', 'b', 'b']), { start: 0, count: 3 });
  assert.deepEqual(trailingRun(['b', null, 'b']), { start: 2, count: 1 });
  assert.deepEqual(trailingRun(['b', 'b', null]), { start: 3, count: 0 });
});

test('sameScreenCheck: stories that all look different are never checked', () => {
  assert.deepEqual(fired(checks('abcde')), []);
});

test('sameScreenCheck: two stories alike are fine', () => {
  assert.deepEqual(fired(checks('abccd')), []);
  assert.deepEqual(fired(checks('aabbc')), []);
});

test('sameScreenCheck: three in a row ask for the story before them, which looked different', () => {
  assert.deepEqual(fired(checks('abccc')), [{ at: 4, kind: 'probe', start: 2, count: 3, probes: [1] }]);
  // A story that failed in between is no proof: the last one that was captured is asked.
  assert.deepEqual(fired(checks('a-ccc')), [{ at: 4, kind: 'probe', start: 2, count: 3, probes: [0] }]);
});

test('sameScreenCheck: a run found to be stories alike is not checked again as it grows', () => {
  const keys = ['a', 'b', 'b', 'b'];
  assert.equal(sameScreenCheck(keys, PASS, new Set()).kind, 'probe');
  assert.deepEqual(sameScreenCheck([...keys, 'b'], PASS, new Set([1])), { kind: 'ok' });
  // A new run after it is.
  assert.equal(sameScreenCheck([...keys, 'c', 'c', 'c'], [...PASS, ...stories('X/1')], new Set([1])).kind, 'probe');
});

test('sameScreenCheck: at the end of the pass one or two stories are checked too: no more follow', () => {
  // The app may have crashed at the last story, or the one before it.
  assert.deepEqual(fired(checks('abcdef')), [{ at: 5, kind: 'probe', start: 5, count: 1, probes: [4] }]);
  assert.deepEqual(fired(checks('abcdee')), [{ at: 5, kind: 'probe', start: 4, count: 2, probes: [3] }]);
  assert.deepEqual(fired(checks('abcde-')), [], 'the last one failed, and says so itself');
  assert.deepEqual(fired(checks('abcddd', PASS, new Set([3]))), [], 'checked already');
  assert.deepEqual(fired(checks('aa', PASS.slice(0, 2))), [], 'nothing to compare with');
  assert.deepEqual(fired(checks('-a', PASS.slice(0, 2))), []);
});

test('sameScreenCheck: a run that starts the pass asks later stories, of other components first', () => {
  const many = stories('Modal/A Modal/B Modal/C Modal/D Sheet/A Sheet/B Card/A Text/A Tag/A');
  // Up to three: one that looks the same too (another closed modal) proves nothing.
  assert.deepEqual(fired(checks('xxx', many)), [{ at: 2, kind: 'probe', start: 0, count: 3, probes: [4, 6, 7] }]);
  // Avatar/Small, Avatar/Large, Button/Primary alike: Card/Default is the first of another component.
  assert.deepEqual(fired(checks('xxx')), [{ at: 2, kind: 'probe', start: 0, count: 3, probes: [5, 3, 4] }]);
  const buttons = stories('Button/A Button/B Button/C Button/D');
  assert.deepEqual(fired(checks('xxx', buttons)), [{ at: 2, kind: 'probe', start: 0, count: 3, probes: [3] }]);
});

test('sameScreenCheck: a tiny storybook never fails, it only warns when its three stories look the same', () => {
  for (const n of [1, 2]) assert.deepEqual(fired(checks('x'.repeat(n), PASS.slice(0, n))), []);
  assert.deepEqual(fired(checks('xxx', PASS.slice(0, 3))), [{ at: 2, kind: 'alike', start: 0, count: 3 }]);
});

test('sameScreenCheck: a pass that looks the same throughout is checked as soon as three stories do', () => {
  assert.deepEqual(fired(checks('xxxxxx')), [
    { at: 2, kind: 'probe', start: 0, count: 3, probes: [5, 3, 4] },
    // Had the screen moved for Card/Default, the run would be marked and not checked again; it did not.
    { at: 3, kind: 'probe', start: 0, count: 4, probes: [5, 4] },
    { at: 4, kind: 'probe', start: 0, count: 5, probes: [5] },
    { at: 5, kind: 'alike', start: 0, count: 6 },
  ]);
});

test('sameScreenCheck: after reopening the app, the stories since the last good one are checked afresh', () => {
  // The app crashed at Button/Primary: three error pages in a row, and Avatar/Large shows it too.
  const before = ['a', 'b', 'E', 'E', 'E'];
  const stuck = sameScreenCheck(before, PASS, new Set());
  assert.deepEqual(stuck, { kind: 'probe', start: 2, count: 3, probes: [1] });
  // The capture reopens the app, forgets those three and captures them again.
  const kept = before.slice(0, stuck.kind === 'probe' ? stuck.start : 0);
  // The recovery worked: the stories render, and nothing is checked.
  assert.deepEqual(fired(checks([...kept, 'c', 'd', 'e'].join(''))), []);
  // It did not: the same check comes back, and the second time the capture gives up.
  assert.deepEqual(sameScreenCheck([...kept, 'E', 'E', 'E'], PASS, new Set()), stuck);
});

test('storyList: names a few stories and counts the rest', () => {
  assert.equal(storyList(PASS.slice(0, 1)), 'Avatar › Small');
  assert.equal(storyList(PASS.slice(0, 3)), 'Avatar › Small, Avatar › Large and Button › Primary');
  assert.equal(storyList(PASS), 'Avatar › Small, Avatar › Large, Button › Primary, Button › Secondary and 2 more');
});

test('stuckScreenMessage: says what happened, where to look and what to do', () => {
  const message = stuckScreenMessage({
    stories: PASS.slice(2, 5),
    platform: 'android',
    theme: 'dark',
    reopened: true,
    screenFile: 'out/stuck-screen.png',
    logFile: 'out/metro.log',
  });
  assert.equal(
    message,
    'The app did not render the stories: the android screen stayed the same for 3 stories in a row ' +
      '(Button › Primary, Button › Secondary and Button › Ghost; dark) and did not change for another story either, ' +
      'also after reopening the app.\n' +
      `It probably shows an error page (e.g. Expo Go's "Something went wrong"): see out/stuck-screen.png.\n` +
      "This is not a visual change: the capture stopped without a result. Run it again; if it happens again, look for the app's error in out/metro.log.",
  );
});

test('stuckScreenMessage: the last story of a pass', () => {
  const at = { platform: 'ios', theme: 'light', reopened: false, screenFile: 's.png', logFile: 'm.log' };
  assert.match(
    stuckScreenMessage({ ...at, stories: PASS.slice(5) }),
    /^The app did not render the last story: the ios screen of Card › Default \(light\) did not change for another story\.\n/,
  );
});

test('appearanceUnchanged: only when every story captured in both looks the same in both', () => {
  const light = new Map([
    ['a', '1'],
    ['b', '2'],
  ]);
  assert.equal(appearanceUnchanged(light, new Map(light)), true);
  assert.equal(appearanceUnchanged(light, new Map([...light, ['b', '3']])), false, 'one story changed: the switch applied');
  assert.equal(appearanceUnchanged(light, new Map([['a', '1']])), true, 'a story that failed in one is left out');
  assert.equal(appearanceUnchanged(light, new Map()), false, 'nothing to compare');
});
