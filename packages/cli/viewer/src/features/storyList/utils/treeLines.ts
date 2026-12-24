// The story list as a WAI-ARIA tree: the visible lines (folders, components and stories) in order,
// and where the arrow keys go from a line. Pure, so that Node can test it.

import { countStories, createTree, getStoryId, type Item, type TreeRoot } from '../../../lib/model.ts';

type GroupLine = {
  type: 'group';
  /** "UI/Forms": the folder path, which is also how its collapsed state is remembered. */
  path: string;
  name: string;
  depth: number;
  /** A component (it holds stories) rather than a folder (it holds components or folders). */
  isComponent: boolean;
  count: number;
  isExpanded: boolean;
  /** Index of the parent group's line, or -1 at the top. */
  parent: number;
};
type StoryLine = { type: 'story'; item: Item; depth: number; parent: number };
export type TreeLine = GroupLine | StoryLine;

/** A line's id: the path of its section, or its story's id. */
export const getLineId = (line: TreeLine): string => (line.type === 'group' ? `g:${line.path}` : `s:${getStoryId(line.item)}`);

/** The lines of the tree for these stories (one capture per story), with collapsed sections closed. */
export const getTreeLines = (rows: readonly Item[], isCollapsed: (path: string) => boolean): TreeLine[] => {
  // NOTE: built by appending, because each line's parent is the index its group got.
  const lines: TreeLine[] = [];
  const addLines = (node: TreeRoot, depth: number, parent: number): void => {
    [...node.kids.values()].forEach((kid) => {
      const isExpanded = !isCollapsed(kid.path);
      const at = lines.length;
      lines.push({
        type: 'group',
        path: kid.path,
        name: kid.name,
        depth,
        isComponent: kid.items.length > 0,
        count: countStories(kid),
        isExpanded,
        parent,
      });
      if (!isExpanded) return;
      kid.items.forEach((item) => lines.push({ type: 'story', item, depth: depth + 1, parent: at }));
      addLines(kid, depth + 1, at);
    });
  };
  addLines(createTree(rows), 0, -1);
  return lines;
};

const TREE_KEYS = ['ArrowDown', 'ArrowUp', 'ArrowLeft', 'ArrowRight', 'Home', 'End'] as const;
export type TreeKey = (typeof TREE_KEYS)[number];
export const isTreeKey = (key: string): key is TreeKey => (TREE_KEYS as readonly string[]).includes(key);
export type TreeMove = { focus: number } | { expand: string } | { collapse: string } | null;

/** What a key does on line `at`: move the focus to another line, or open or close a section. */
export const getTreeMove = (lines: readonly TreeLine[], { at, key }: { at: number; key: TreeKey }): TreeMove => {
  const line = lines[at];
  if (!line) return lines.length ? { focus: 0 } : null;
  switch (key) {
    case 'ArrowDown':
      return at + 1 < lines.length ? { focus: at + 1 } : null;
    case 'ArrowUp':
      return at > 0 ? { focus: at - 1 } : null;
    case 'Home':
      return { focus: 0 };
    case 'End':
      return { focus: lines.length - 1 };
    case 'ArrowRight':
      // NOTE: a closed section opens; an open one moves to its first line; a story does nothing.
      if (line.type !== 'group') return null;
      if (!line.isExpanded) return { expand: line.path };
      return lines[at + 1]?.parent === at ? { focus: at + 1 } : null;
    case 'ArrowLeft':
      // NOTE: an open section closes; anything else moves to its section.
      if (line.type === 'group' && line.isExpanded) return { collapse: line.path };
      return line.parent >= 0 ? { focus: line.parent } : null;
  }
};

/** Each line with its 1-based position among its siblings, and their number (aria-posinset, aria-setsize). */
export const getSiblingPositions = (lines: readonly TreeLine[]): { line: TreeLine; position: number; size: number }[] => {
  const siblings = lines.reduce((map, line, n) => map.set(line.parent, [...(map.get(line.parent) ?? []), n]), new Map<number, number[]>());
  return lines.map((line, n) => {
    const group = siblings.get(line.parent) ?? [n];
    return { line, position: group.indexOf(n) + 1, size: group.length };
  });
};
