// What the stage says when no story is open.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { getEmptyText } from '../src/features/stage/utils/emptyText.ts';
import { createModel, type CaptureError, type Item } from '../src/lib/model.ts';

const capture = (id: string, theme: string): Item => ({ key: `${id}__${theme}`, id, title: id, name: id, theme, status: 'unchanged' });
const fail = (id: string, theme: string): CaptureError => ({
  key: `${id}__${theme}`,
  id,
  title: id,
  name: id,
  theme,
  side: 'head',
  error: 'boom',
});
const modelOf = (items: Item[], errors: CaptureError[] = []) =>
  createModel({
    meta: { label: '', prLabel: '', prUrl: '', sha: '', generated: '' },
    totals: { changed: 0, added: 0, removed: 0, unchanged: items.length },
    styles: {},
    items,
    errors,
  });
const same = [capture('a', 'light'), capture('a', 'dark'), capture('b', 'light'), capture('b', 'dark')];

describe('the empty stage', () => {
  it('says that nothing changed only when everything was compared, and counts stories, not captures', () => {
    assert.deepEqual(getEmptyText(modelOf(same), 'all'), {
      title: 'No visual changes',
      text: 'Compared 2 stories with the base branch: nothing changed.',
    });
    assert.equal(getEmptyText(modelOf(same.slice(0, 2)), 'all').text, 'Compared 1 story with the base branch: nothing changed.');
    assert.deepEqual(getEmptyText(modelOf(same, [fail('c', 'light'), fail('c', 'dark')]), 'all'), {
      title: 'Not everything was compared',
      text: 'What was compared looks the same as on the base branch. 1 story could not be captured, and may have changed: the list says which.',
    });
    assert.deepEqual(getEmptyText(modelOf([], [fail('c', 'light'), fail('d', 'light')]), 'all'), {
      title: 'Not everything was compared',
      text: '2 stories could not be captured, and may have changed: the list says which.',
    });
    assert.equal(getEmptyText(modelOf([]), 'all').text, 'There are no stories in this report.');
  });

  it('is about the filter when there are stories to open', () => {
    const some = { ...modelOf(same, [fail('c', 'light')]), browsable: same };
    assert.equal(getEmptyText(some, 'unchanged').title, 'Nothing changed here');
    assert.equal(getEmptyText(some, 'changed').title, 'No story matches');
  });
});
