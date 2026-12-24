/* oxlint-disable typescript/no-unsafe-type-assertion */
// The stories as a tree, as in Storybook's sidebar: folders, components, and one line per story (its
// themes are a switch in the toolbar). It is a WAI-ARIA tree, with the focus and the keys of
// hooks/useTreeFocus.ts.

import { useMemo } from 'react';

import { useViewer } from '../../../hooks/useViewer.ts';
import { formatNumber, formatStoryName } from '../../../lib/format.ts';
import { getStoryId, type Item } from '../../../lib/model.ts';
import { isCollapsed } from '../../../stores/folders.ts';
import { resetFilters } from '../../../stores/navigation.ts';
import { formatRowSub, getPostedState, getShown, getTextOnlyShown, isStoryRejected, isStoryViewed } from '../../../stores/selectors.ts';
import { getModel, type ViewerState } from '../../../stores/viewer.ts';
import { useTreeFocus } from '../hooks/useTreeFocus.ts';
import { getLineId, getSiblingPositions, getTreeLines } from '../utils/treeLines.ts';
import { NotCaptured } from './NotCaptured.tsx';
import { GroupRow, StoryRow } from './TreeItems.tsx';

const selectTree = (state: ViewerState) => ({
  filter: state.filter,
  query: state.query,
  key: state.key,
  theme: state.theme,
  collapsed: state.collapsed,
  viewed: state.viewed,
  review: state.review,
  revealCount: state.revealCount,
  revealFolder: state.revealFolder,
});

export const StoryTree = () => {
  const tree = useViewer(selectTree);

  const state = tree as unknown as ViewerState;
  const rows = useMemo(() => getShown(state), [tree.filter, tree.query, tree.key, tree.theme]); // oxlint-disable-line react/exhaustive-deps
  const lines = useMemo(() => getTreeLines(rows, (path) => isCollapsed(state, path)), [rows, tree.collapsed, tree.query]); // oxlint-disable-line react/exhaustive-deps
  const positions = useMemo(() => getSiblingPositions(lines), [lines]);
  const open = tree.key ? getModel().byKey.get(tree.key) : undefined;
  const currentStory = open ? getStoryId(open) : null;
  const textOnly = getTextOnlyShown(state);
  const isTextOnlyOpen = tree.filter === 'unchanged' || !rows.length;
  const { listRef, tabbableId, handleKeyDown, handleFocus } = useTreeFocus(lines, {
    currentStory,
    revealCount: tree.revealCount,
    revealFolder: tree.revealFolder,
  });

  return (
    <nav className="list" id="list" aria-label="Story tree" ref={listRef}>
      <NotCaptured />
      {lines.length > 0 ? (
        // oxlint-disable-next-line jsx-a11y/interactive-supports-focus -- a tree takes focus through its items (roving tabindex), not itself.
        <div role="tree" aria-label="Stories" onKeyDown={handleKeyDown} onFocus={handleFocus}>
          {positions.map(({ line, position, size }) => {
            const lineId = getLineId(line);
            const place = { lineId, isTabbable: lineId === tabbableId, level: line.depth + 1, position, size };
            return line.type === 'group' ? (
              <GroupRow
                key={lineId}
                {...place}
                path={line.path}
                name={line.name}
                depth={line.depth}
                isComponent={line.isComponent}
                count={line.count}
                isExpanded={line.isExpanded}
              />
            ) : (
              <StoryRow
                key={lineId}
                {...place}
                item={line.item}
                depth={line.depth}
                isCurrent={currentStory === getStoryId(line.item)}
                isViewed={isStoryViewed(state, line.item)}
                isRejected={isStoryRejected(state, line.item)}
                posted={getPostedState(line.item)}
                sub={formatRowSub(state, line.item)}
              />
            );
          })}
        </div>
      ) : null}
      {textOnly.length > 0 ? (
        <TextOnlyList
          key={String(isTextOnlyOpen)}
          items={textOnly}
          isOpen={isTextOnlyOpen}
          hasHidden={rows.some((item) => item.status === 'unchanged')}
        />
      ) : null}
      {!lines.length && !textOnly.length && getModel().items.length > 0 ? (
        <p className="list-empty">
          No story matches.{' '}
          <button type="button" onClick={resetFilters}>
            Show all stories
          </button>
        </p>
      ) : null}
    </nav>
  );
};

type TextOnlyListProps = { items: readonly Item[]; isOpen: boolean; hasHidden: boolean };

/** Unchanged stories without a snapshot: only their names. */
const TextOnlyList = ({ items, isOpen, hasHidden }: TextOnlyListProps) => (
  <details open={isOpen}>
    <summary className="group-title">{`${formatNumber(items.length)} unchanged${hasHidden ? ', not shown' : ''}`}</summary>
    <ul className="unchanged-list">
      {items.map((item) => (
        <li key={item.key}>{`${formatStoryName(item)} (${item.theme})`}</li>
      ))}
    </ul>
  </details>
);
