// What the stage says when no story is open.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { getEmptyText } from '../src/features/stage/utils/emptyText.ts';
import type { CaptureError, Item } from '../src/lib/model.ts';

const item: Item = { key: 'a__light', title: 'A', name: 'A', theme: 'light', status: 'unchanged' };
const error: CaptureError = { key: 'b__light', id: 'b', title: 'B', name: 'B', theme: 'light', side: 'head', error: 'boom' };

describe('the empty stage', () => {
  it('says that nothing changed only when everything was compared', () => {
    const same = { browsable: [], unchanged: [item, item], errors: [] };
    assert.deepEqual(getEmptyText(same, 'all'), {
      title: 'No visual changes',
      text: 'All 2 stories look the same as on the base branch.',
    });
    assert.deepEqual(getEmptyText({ ...same, errors: [error] }, 'all'), {
      title: 'Not everything was compared',
      text: 'The other 2 stories look the same as on the base branch. 1 could not be captured, and may have changed: the list names them.',
    });
    assert.deepEqual(getEmptyText({ ...same, unchanged: [], errors: [error] }, 'all'), {
      title: 'Not everything was compared',
      text: '1 could not be captured, and may have changed: the list names them.',
    });
    assert.equal(getEmptyText({ ...same, unchanged: [] }, 'all').text, 'There are no stories in this report.');
  });

  it('is about the filter when there are stories to open', () => {
    const some = { browsable: [item], unchanged: [item], errors: [error] };
    assert.equal(getEmptyText(some, 'unchanged').title, 'Nothing changed here');
    assert.equal(getEmptyText(some, 'changed').title, 'No story matches');
  });
});
