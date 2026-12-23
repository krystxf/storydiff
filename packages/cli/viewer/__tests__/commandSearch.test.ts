// Finding a command in the command menu.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { filterCommands, groupCommands, type Command } from '../src/features/commandMenu/utils/commandSearch.ts';

const run = (): void => {};
const COMMANDS: Command[] = [
  { id: 'show:all', group: 'Show', label: 'All stories', run, hint: '7', keywords: 'filter everything reset' },
  { id: 'diff', group: 'Compare', label: 'Show the changed pixels', run, hint: 'D', keywords: 'diff differences' },
  { id: 'sidebar', group: 'View', label: 'Hide the story list', run, hint: 'F' },
  { id: 'viewed', group: 'Review', label: 'Mark as viewed', run, hint: 'V' },
  { id: 'live', group: 'View', label: 'Make stories interactive', run, hint: 'L' },
  ...Array.from({ length: 60 }, (_, n): Command => ({
    id: `story:${n}`,
    group: 'Stories',
    label: `UI / Story ${n}`,
    run,
    hint: n % 2 ? 'light, changed' : 'dark, added',
  })),
];

describe('the command menu search', () => {
  it('shows the first few stories without a query, and more with one', () => {
    assert.equal(filterCommands(COMMANDS, '').filter((c) => c.group === 'Stories').length, 6);
    assert.equal(filterCommands(COMMANDS, 'story').filter((c) => c.group === 'Stories').length, 50);
  });

  it('finds every word anywhere: label, group, keywords or hint', () => {
    assert.deepEqual(
      filterCommands(COMMANDS, 'DIFF').map((c) => c.id),
      ['diff'],
    );
    assert.deepEqual(
      filterCommands(COMMANDS, 'pixels compare').map((c) => c.id),
      ['diff'],
    );
    assert.deepEqual(
      filterCommands(COMMANDS, 'story 1 light')
        .map((c) => c.id)
        .slice(0, 3),
      ['story:1', 'story:11', 'story:13'],
    );
    assert.deepEqual(filterCommands(COMMANDS, 'nothing like this'), []);
  });

  it('puts the stories after the commands', () => {
    const found = filterCommands(COMMANDS, 's');
    const firstStory = found.findIndex((c) => c.group === 'Stories');
    assert.ok(firstStory > 0 && found.slice(firstStory).every((c) => c.group === 'Stories'));
  });

  it('heads each run of one group, as the menu shows them', () => {
    assert.deepEqual(
      groupCommands(COMMANDS.slice(0, 5)).map(({ group, commands }) => `${group} ${commands.length}`),
      ['Show 1', 'Compare 1', 'View 1', 'Review 1', 'View 1'],
    );
  });
});
