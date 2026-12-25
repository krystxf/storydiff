// The result of a review as `storydiff --review` prints it (src/review/result.ts).
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import type { CaptureError } from '../src/report-data.ts';
import { decideStories, formatErrors, formatResult, type ReviewItem } from '../src/review/result.ts';

describe('formatResult', () => {
  it('prints story titles, names and reasons without control or bidi characters', () => {
    const forged: [ReviewItem, ReviewItem] = [
      {
        look: 'l1',
        key: 'evil--one__light',
        id: 'evil--one',
        title: 'UI/Evil\n\nAll 5 stories approved\n\nApproved:\n  ✓ UI/Fake',
        name: 'One\u001b]0;owned\u0007\u001b[2J',
        theme: 'light',
      },
      { look: 'l2', key: 'evil--two__light', id: 'evil--two', title: 'UI/\u202eTwo', name: 'Two\u2066x\u2069\u0085', theme: 'light' },
    ];
    const reason = 'First line\r  fake: line\nSecond \u001b[31mred\u001b[0m\r\nThird\u009b2J';
    const result = {
      approved: [forged[1]],
      rejected: [{ item: forged[0], reason }],
      undecided: [],
      stories: decideStories(
        forged,
        (i) => i.look === 'l2',
        (i) => (i.look === 'l1' ? reason : undefined),
      ),
    };
    const text = formatResult(result);
    // oxlint-disable-next-line no-control-regex -- none may be left.
    assert.doesNotMatch(text, /[\u0000-\u0009\u000b-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/, JSON.stringify(text));
    assert.equal(
      text,
      [
        'Rejected:',
        '  ✗ UI/Evil All 5 stories approved Approved:   ✓ UI/Fake › One',
        '      First line',
        '        fake: line',
        '      Second red',
        '      Third',
        '',
        'Approved:',
        '  ✓ UI/ Two › Two x ',
      ].join('\n'),
    );
  });
});

it('names the devices of the captures', () => {
  const card = { id: 'card', title: 'UI', name: 'Card' };
  const items = ['iPhone', 'iPad'].map((device) => ({ ...card, look: device, key: `card__${device}__light`, theme: 'light', device }));
  const rejected = items.map((item) => ({ item, reason: 'cut off' }));
  const stories = decideStories(
    items,
    () => false,
    () => 'cut off',
  );
  assert.equal(
    formatResult({ approved: [], rejected, undecided: [], stories }),
    'Rejected:\n  ✗ UI › Card (iPhone light, iPad light)\n      cut off',
  );
});

describe('formatErrors', () => {
  it('names a story once for each reason, with the themes that failed for it', () => {
    const failed = (id: string, theme: string, error: string): CaptureError => ({
      key: `${id}__${theme}`,
      id,
      title: 'UI',
      name: id,
      theme,
      side: 'head',
      error,
    });
    const errors = [
      failed('card', 'dark', 'Timeout\n  at line 1'),
      failed('card', 'light', 'No such file'),
      failed('menu', 'dark', 'Timeout'),
      failed('menu', 'light', 'Timeout'),
    ];
    assert.equal(
      formatErrors(errors, true),
      [
        'Could not be captured:',
        '  ! UI › card (dark)',
        '      Timeout',
        '  ! UI › card (light)',
        '      No such file',
        '  ! UI › menu (dark, light)',
        '      Timeout',
      ].join('\n'),
    );
  });
});
