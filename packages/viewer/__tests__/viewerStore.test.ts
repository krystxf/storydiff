// The page's state and its actions (src/stores/viewer.ts), with no page: Node has no DOM and no
// localStorage, which the store does without.
import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';

import type { Item, ReportData } from '../src/lib/model.ts';
import { followLink, initViewer, setMode, stepStory, viewerStore } from '../src/stores/viewer.ts';

const capture = (name: string, theme: string, status: Item['status']): Item => ({
  key: `ui-${name.toLowerCase()}__${theme}`,
  title: 'UI',
  name,
  theme,
  status,
  ...(status !== 'unchanged' && { look: `${name}-${theme}` }),
  snapshots: { after: { html: '', css: [], w: 10, h: 10 } } as unknown as Item['snapshots'],
});
const createData = (items: Item[]): ReportData => ({
  meta: { label: '', prLabel: '', prUrl: '', sha: '', generated: '', approvals: false, scale: 2 },
  totals: { changed: 0, added: 0, removed: 0, unchanged: 0 },
  styles: {},
  items,
});
const { get } = viewerStore;

describe('the compare mode', () => {
  beforeEach(() =>
    initViewer(
      createData([capture('A', 'dark', 'changed'), capture('B', 'dark', 'added'), capture('C', 'dark', 'changed')]),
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
