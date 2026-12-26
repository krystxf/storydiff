// The story list as a WAI-ARIA tree: its lines, and where the keys go.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { getSiblingPositions, getTreeLines, getTreeMove, type TreeLine } from '../src/features/storyList/utils/treeLines.ts';
import type { Item } from '../src/lib/model.ts';

const story = (title: string, name: string): Item => ({
  key: `${title}/${name}__light`,
  id: `${title}/${name}`,
  title,
  name,
  theme: 'light',
  status: 'changed',
});
const ROWS = [story('UI/Button', 'Primary'), story('UI/Button', 'Ghost'), story('UI/Forms/Input', 'Empty'), story('Pages/Home', 'Default')];
const describeLine = (line: TreeLine): string =>
  line.type === 'group'
    ? `${'  '.repeat(line.depth)}${line.path}${line.isExpanded ? '' : ' +'}`
    : `${'  '.repeat(line.depth)}- ${line.item.name}`;

describe('the story tree', () => {
  it('files stories as Storybook does, in the order they come', () => {
    const lines = getTreeLines(ROWS, () => false);
    assert.deepEqual(lines.map(describeLine), [
      'UI',
      '  UI/Button',
      '    - Primary',
      '    - Ghost',
      '  UI/Forms',
      '    UI/Forms/Input',
      '      - Empty',
      'Pages',
      '  Pages/Home',
      '    - Default',
    ]);
    const button = lines[1];
    assert.ok(button?.type === 'group' && button.isComponent && button.count === 2);
    const forms = lines[4];
    assert.ok(forms?.type === 'group' && !forms.isComponent && forms.count === 1);
  });

  it('hides what is inside a closed section', () => {
    const lines = getTreeLines(ROWS, (path) => path === 'UI');
    assert.deepEqual(lines.map(describeLine), ['UI +', 'Pages', '  Pages/Home', '    - Default']);
  });

  it('moves as a tree: up, down, the ends, into and out of sections', () => {
    const lines = getTreeLines(ROWS, () => false);
    assert.deepEqual(getTreeMove(lines, { at: 0, key: 'ArrowDown' }), { focus: 1 });
    assert.deepEqual(getTreeMove(lines, { at: 0, key: 'ArrowUp' }), null);
    assert.deepEqual(getTreeMove(lines, { at: 9, key: 'ArrowDown' }), null);
    assert.deepEqual(getTreeMove(lines, { at: 5, key: 'Home' }), { focus: 0 });
    assert.deepEqual(getTreeMove(lines, { at: 0, key: 'End' }), { focus: 9 });
    assert.deepEqual(getTreeMove(lines, { at: 1, key: 'ArrowRight' }), { focus: 2 }, 'an open section: its first line');
    assert.deepEqual(getTreeMove(lines, { at: 2, key: 'ArrowRight' }), null, 'a story');
    assert.deepEqual(getTreeMove(lines, { at: 3, key: 'ArrowLeft' }), { focus: 1 }, 'a story: its section');
    assert.deepEqual(getTreeMove(lines, { at: 1, key: 'ArrowLeft' }), { collapse: 'UI/Button' });
    assert.deepEqual(getTreeMove(lines, { at: 0, key: 'ArrowLeft' }), { collapse: 'UI' });
    const closed = getTreeLines(ROWS, (path) => path === 'UI/Button');
    assert.deepEqual(getTreeMove(closed, { at: 1, key: 'ArrowRight' }), { expand: 'UI/Button' });
    assert.deepEqual(getTreeMove(closed, { at: 1, key: 'ArrowLeft' }), { focus: 0 }, 'a closed section: its parent');
  });

  it('says where each line is among its siblings', () => {
    const lines = getTreeLines(ROWS, () => false);
    assert.deepEqual(
      getSiblingPositions(lines).map(({ position, size }) => `${position}/${size}`),
      ['1/2', '1/2', '1/2', '2/2', '2/2', '1/1', '1/1', '2/2', '1/1', '1/1'],
    );
  });
});
