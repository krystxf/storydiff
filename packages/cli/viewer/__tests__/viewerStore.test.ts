// The page's state and its actions (src/stores), with no page: Node has no DOM and no
// localStorage, which the store does without.
import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';

import type { Item, ReportData } from '../src/lib/model.ts';
import { goToNextUnviewed, setFilter, setSearch, stepStory, switchToNext } from '../src/stores/navigation.ts';
import { followLink, initViewer } from '../src/stores/report.ts';
import { applyReview, requestReview, setReviewBackend } from '../src/stores/review.ts';
import { formatRowSub, formatScope } from '../src/stores/selectors.ts';
import { markViewed } from '../src/stores/viewed.ts';
import { viewerStore } from '../src/stores/viewer.ts';
import { setListOpen, setMode } from '../src/stores/viewSwitches.ts';

const capture = (name: string, theme: string, status: Item['status']): Item => ({
  key: `ui-${name.toLowerCase()}__${theme}`,
  id: `ui-${name.toLowerCase()}`,
  title: 'UI',
  name,
  theme,
  status,
  ...(status !== 'unchanged' && { look: `${name}-${theme}` }),
  snapshots: { after: { html: '', css: [], htmlAttrs: {}, bodyAttrs: {}, w: 10, h: 10, page: { x: 0, y: 0, w: 10, h: 10 } } },
});
const createData = (items: Item[]): ReportData => ({
  meta: { label: '', prLabel: '', prUrl: '', sha: '', generated: '' },
  totals: { changed: 0, added: 0, removed: 0, unchanged: 0 },
  styles: {},
  items,
});
const { get } = viewerStore;

describe('the compare mode', () => {
  beforeEach(() =>
    initViewer(
      createData([capture('A', 'dark', 'changed'), capture('B', 'dark', 'added'), capture('C', 'dark', 'changed')]),
      { kind: 'none' },
      '#ui-a__dark',
    ),
  );

  it('stays the chosen one after a story with nothing to compare', () => {
    setMode('swipe');
    // The list's order: the changed stories, then the added one.
    stepStory(1);
    assert.deepEqual([get().key, get().mode], ['ui-c__dark', 'swipe']);
    stepStory(1);
    assert.deepEqual([get().key, get().mode], ['ui-b__dark', 'single']);
    stepStory(-1);
    assert.deepEqual([get().key, get().mode], ['ui-c__dark', 'swipe']);
  });

  it('of a link is kept too, and a link that names none means 2 up', () => {
    followLink('#ui-c__dark:overlay');
    stepStory(1);
    stepStory(-1);
    assert.deepEqual([get().key, get().mode], ['ui-c__dark', 'overlay']);
    followLink('#ui-a__dark');
    assert.equal(get().mode, '2up');
  });
});

it('keeps the list open on a phone while it is searched and filtered, and closes it for the next story', () => {
  initViewer(createData([capture('Badge', 'dark', 'added'), capture('Switch', 'dark', 'changed')]), { kind: 'none' }, '#ui-switch__dark');
  setListOpen(true);
  setSearch('b');
  assert.deepEqual([get().key, get().isListOpen], ['ui-badge__dark', true]);
  setSearch('');
  assert.deepEqual([get().key, get().isListOpen], ['ui-switch__dark', true]);
  setFilter('added');
  assert.deepEqual([get().key, get().isListOpen], ['ui-badge__dark', true]);
  setFilter('all');
  stepStory(-1);
  assert.deepEqual([get().key, get().isListOpen], ['ui-switch__dark', false]);
});

describe('with several devices', () => {
  const on = (name: string, device: string, status: Item['status'], theme = 'dark'): Item => ({
    ...capture(name, theme, status),
    id: name,
    key: `${name}__${device}__${theme}`,
    device,
  });
  const devices = ['One', 'Two'].map((name) => ({ name, os: 'iOS 27.2', udid: name, scale: 3 }));
  const start = (items: Item[], hash = ''): void => {
    const data = createData(items);
    initViewer({ ...data, meta: { ...data.meta, devices } }, { kind: 'none' }, hash);
  };

  it('opens a story on the device that it changed on', () => {
    start([on('A', 'One', 'unchanged'), on('A', 'Two', 'changed'), on('B', 'One', 'changed'), on('B', 'Two', 'unchanged')]);
    assert.equal(get().key, 'A__Two__dark');
    stepStory(1);
    assert.equal(get().key, 'B__One__dark');
  });

  it('chooses the device alone with its switch, not the theme that the story is open in', () => {
    const items = ['A', 'B', 'C'].flatMap((name) =>
      ['One', 'Two'].flatMap((device) => [on(name, device, 'changed'), on(name, device, name === 'B' ? 'unchanged' : 'changed', 'light')]),
    );
    start(items, '#A__One__light');
    stepStory(1);
    switchToNext('device');
    assert.equal(get().key, 'B__Two__dark');
    stepStory(1);
    assert.equal(get().key, 'C__Two__light');
  });

  it('names devices only for a story that is on some, in a report with web stories too', () => {
    const web = [capture('Web', 'dark', 'changed'), capture('Web', 'light', 'unchanged')];
    const app = [on('App', 'One', 'changed'), on('App', 'Two', 'unchanged')];
    const alone = on('Alone', 'Two', 'changed');
    start([...web, ...app, alone]);
    assert.deepEqual(
      [web[0], app[0], alone].map((item) => item && [formatRowSub(get(), item).trim(), formatScope([item])]),
      [
        ['dark ·', 'dark theme'],
        ['One · dark ·', 'dark theme on One'],
        ['Two · dark ·', 'dark theme on Two'],
      ],
    );
  });
});

it('starts a review on the capture that changed again, not on the one that is approved', () => {
  const data = createData([capture('A', 'dark', 'changed'), capture('A', 'light', 'changed')]);
  initViewer({ ...data, meta: { ...data.meta, review: { api: '/api', token: 'token' } } }, { kind: 'none' }, '');
  applyReview({}, new Set(['A-dark']));
  assert.equal(get().key, 'ui-a__light');
});

it('moves on after a decision that is saved while an earlier one fails', async () => {
  const items = [capture('A', 'dark', 'changed'), capture('B', 'dark', 'changed'), capture('C', 'dark', 'changed')] as const;
  const data = createData([...items]);
  initViewer({ ...data, meta: { ...data.meta, review: { api: '/api', token: 'token' } } }, { kind: 'none' }, '#ui-a__dark');
  const answers: ((error: string | null) => void)[] = [];
  const answer = () => new Promise<string | null>((resolve) => answers.push(resolve));
  setReviewBackend({ decide: answer, approveAll: answer, submit: answer });
  const approve = (item: Item) =>
    requestReview({ send: ({ decide }) => decide([], { verdict: 'approved' }), what: '', moveOn: { item, wanted: 'approved' } });
  const first = approve(items[0]);
  stepStory(1);
  const second = approve(items[1]);
  answers[0]?.('EACCES');
  await first;
  applyReview({}, new Set(['B-dark']));
  answers[1]?.(null);
  await second;
  assert.equal(get().key, 'ui-c__dark');
});

it('goes back to the chosen theme after a story that changed in another one only', () => {
  const items = ['A', 'B', 'C'].flatMap((name) => [
    capture(name, 'dark', 'changed'),
    capture(name, 'light', name === 'B' ? 'unchanged' : 'changed'),
  ]);
  initViewer(createData(items), { kind: 'none' }, '#ui-a__light');
  stepStory(1);
  assert.equal(get().key, 'ui-b__dark');
  stepStory(1);
  assert.equal(get().key, 'ui-c__light', 'the theme of the link');
  switchToNext('theme');
  stepStory(-2);
  assert.equal(get().key, 'ui-a__dark');
});

describe('N with nowhere to go', () => {
  const items = [capture('A', 'dark', 'changed'), capture('A', 'light', 'changed'), capture('B', 'dark', 'added')];
  const press = (): string => {
    goToNextUnviewed();
    return get().hint;
  };

  it('does not say that all is decided in a review while the open story is not', () => {
    const data = createData(items);
    initViewer({ ...data, meta: { ...data.meta, review: { api: '/api', token: 'token' } } }, { kind: 'none' }, '#ui-b__dark');
    applyReview({}, new Set(['A-dark', 'A-light']));
    assert.equal(press(), 'Every other story is decided.');
    applyReview({}, new Set(['A-dark']));
    setFilter('added');
    assert.equal(press(), 'Every other story shown here is decided. The filter hides one undecided story.');
    applyReview({}, new Set(['A-dark', 'A-light', 'B-dark']));
    assert.equal(press(), 'Every story is decided. Press Submit review to send your decisions.');
  });

  it('does not say that all is viewed in a file while the open story is not, and counts stories, not themes', () => {
    initViewer(createData(items), { kind: 'none' }, '#ui-b__dark');
    setFilter('added');
    assert.equal(press(), 'Every other story shown here is viewed. The filter hides one unviewed story.');
    markViewed();
    assert.equal(press(), 'Every story shown here is viewed. The filter hides one unviewed story.');
  });
});
