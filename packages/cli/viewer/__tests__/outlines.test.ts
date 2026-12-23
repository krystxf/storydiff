// The accessibility outlines find an issue's element in a snapshot by axe's selector, shortened from
// the front when the snapshot does not have the page around the story.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { formatTarget, getTargetSelectors, splitSelector } from '../src/features/a11y/utils/outlines.ts';

describe('axe targets', () => {
  it('splits a selector at its top-level combinators only', () => {
    assert.deepEqual(splitSelector('#root > .card button'), [
      { before: '', text: '#root' },
      { before: ' > ', text: '.card' },
      { before: ' ', text: 'button' },
    ]);
    assert.deepEqual(
      splitSelector('a[title="x > y"] + :is(.b ~ .c) .d\\ e').map((part) => part.text),
      ['a[title="x > y"]', ':is(.b ~ .c)', '.d\\ e'],
    );
  });

  it('tries the whole selector first, then shorter ones', () => {
    assert.deepEqual(getTargetSelectors(['#storybook-root > div > button']), ['#storybook-root > div > button', 'div > button', 'button']);
    assert.deepEqual(getTargetSelectors([['iframe', '#inner .x']]), ['#inner .x', '.x'], 'the innermost of a nested target');
    assert.deepEqual(getTargetSelectors([]), []);
  });

  it('shows a target as one line', () => {
    assert.equal(formatTarget({ target: ['.a'], html: '', failureSummary: '' }), '.a');
    assert.equal(formatTarget({ target: [['iframe', '.b']], html: '', failureSummary: '' }), 'iframe .b');
  });
});
