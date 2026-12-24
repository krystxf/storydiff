/* oxlint-disable typescript/no-unsafe-type-assertion */
// The stories as a tree, as in Storybook's sidebar: folders, components, and one line per story (its
// themes are a switch in the toolbar). It is a WAI-ARIA tree: one line takes the Tab stop, the arrow
// keys move between lines and open or close sections, Home and End go to the ends, and moving onto a
// story opens it (as J and K do anywhere on the page).

import { useLayoutEffect, useMemo, useRef, useState, type FocusEvent, type KeyboardEvent } from 'react';

import { useViewer } from '../../../hooks/useViewer.ts';
import { formatNumber, formatStoryName } from '../../../lib/format.ts';
import { consumeKey } from '../../../lib/keyEvents.ts';
import { getFolders, getStoryId, type Item } from '../../../lib/model.ts';
import {
  collapseGroup,
  expandGroup,
  formatRowSub,
  getModel,
  getPostedState,
  getShown,
  getTextOnlyShown,
  isCollapsed,
  isStoryRejected,
  isStoryViewed,
  resetFilters,
  selectFromList,
  toggleGroup,
  type ViewerState,
} from '../../../stores/viewer.ts';
import { getSiblingPositions, getTreeLines, getTreeMove, isTreeKey, type TreeLine } from '../utils/treeLines.ts';
import { NotCaptured } from './NotCaptured.tsx';
import { GroupRow, StoryRow } from './TreeItems.tsx';

const getLineId = (line: TreeLine): string => (line.type === 'group' ? `g:${line.path}` : `s:${getStoryId(line.item)}`);
const getLineIdOf = (target: EventTarget): string | undefined => (target instanceof HTMLElement ? target.dataset.line : undefined);
const isReducedMotion = (): boolean => matchMedia('(prefers-reduced-motion: reduce)').matches;

/** Scroll a list, and only the list, until an element shows. (scrollIntoView would also scroll a page that
 *  embeds the report in a frame.) */
const revealIn = (list: HTMLElement, el: Element): void => {
  const [box, frame] = [el.getBoundingClientRect(), list.getBoundingClientRect()];
  if (box.top < frame.top) list.scrollTop -= frame.top - box.top + 8;
  else if (box.bottom > frame.bottom) list.scrollTop += box.bottom - frame.bottom + 8;
};

const isInsideFolder = (title: string, path: readonly string[]): boolean => {
  const own = getFolders(title);
  return path.every((name, n) => own[n] === name);
};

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
  const [focusedId, setFocusedId] = useState<string | null>(null);
  const listRef = useRef<HTMLElement>(null);
  const tree = useViewer(selectTree);

  const state = tree as unknown as ViewerState;
  const rows = useMemo(() => getShown(state), [tree.filter, tree.query, tree.key, tree.theme]); // oxlint-disable-line react/exhaustive-deps
  const lines = useMemo(() => getTreeLines(rows, (path) => isCollapsed(state, path)), [rows, tree.collapsed, tree.query]); // oxlint-disable-line react/exhaustive-deps
  const positions = useMemo(() => getSiblingPositions(lines), [lines]);
  const ids = lines.map(getLineId);
  const open = tree.key ? getModel().byKey.get(tree.key) : undefined;
  const currentStory = open ? getStoryId(open) : null;
  // NOTE: the line with the Tab stop is the last one the keyboard was on, else the open story's, else the first.
  const tabbableId = [focusedId, currentStory && `s:${currentStory}`, ids[0]].find((id) => !!id && ids.includes(id));
  const textOnly = getTextOnlyShown(state);
  const isTextOnlyOpen = tree.filter === 'unchanged' || !rows.length;

  const focusLine = (at: number): void => {
    const line = lines[at];
    if (!line || !listRef.current) return;
    const id = getLineId(line);
    const el = listRef.current.querySelector<HTMLElement>(`[data-line="${CSS.escape(id)}"]`);
    if (!el) return;
    setFocusedId(id);
    el.focus({ preventScroll: true });
    revealIn(listRef.current, el);
    // NOTE: the selection follows the focus, as J and K.
    if (line.type === 'story') selectFromList(line.item.key);
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    const at = ids.indexOf(getLineIdOf(event.target) ?? '');
    const line = lines[at];
    if (!line || event.altKey || event.ctrlKey || event.metaKey) return;
    if (isTreeKey(event.key)) {
      event.preventDefault();
      consumeKey(event);
      const move = getTreeMove(lines, { at, key: event.key });
      if (move && 'focus' in move) focusLine(move.focus);
      else if (move && 'expand' in move) expandGroup(move.expand);
      else if (move) collapseGroup(move.collapse);
    } else if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      consumeKey(event);
      if (line.type === 'group') toggleGroup(line.path);
      else selectFromList(line.item.key);
    }
  };

  const handleFocus = (event: FocusEvent<HTMLDivElement>): void => {
    const id = getLineIdOf(event.target);
    if (id) setFocusedId(id);
  };

  // NOTE: opening a story from elsewhere (J and K, the command menu, a link) scrolls its row into view, and its
  // row takes the Tab stop (and the focus, when the tree had it), so the arrows go on from there.
  useLayoutEffect(() => {
    const list = listRef.current;
    const row = list?.querySelector<HTMLElement>('.row[aria-current="true"]');
    if (!row || !list) return;
    revealIn(list, row);
    setFocusedId(row.dataset.line ?? null);
    if (list.contains(document.activeElement) && document.activeElement !== row) row.focus({ preventScroll: true });
  }, [tree.revealCount]);

  // NOTE: the crumbs scroll to the first story filed under a folder, with its heading at the top.
  useLayoutEffect(() => {
    const list = listRef.current;
    const ask = tree.revealFolder;
    if (!list || !ask) return;
    const heading = [...list.querySelectorAll<HTMLElement>('.group-title[data-title]')].find((el) =>
      isInsideFolder(el.dataset.title ?? '', ask.path),
    );
    if (!heading) return;
    list.scrollTo({
      top: list.scrollTop + heading.getBoundingClientRect().top - list.getBoundingClientRect().top,
      behavior: isReducedMotion() ? 'auto' : 'smooth',
    });
    const next = heading.nextElementSibling;
    if (next instanceof HTMLElement) {
      setFocusedId(next.dataset.line ?? null);
      next.focus({ preventScroll: true });
    }
  }, [tree.revealFolder]);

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
