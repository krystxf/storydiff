// The focus in the story tree. One line takes the Tab stop, the arrow keys move between lines and open or
// close sections, Home and End go to the ends, and moving onto a story opens it (as J and K do anywhere on
// the page).

import { useLayoutEffect, useRef, useState, type FocusEvent, type KeyboardEvent } from 'react';

import { consumeKey } from '../../../lib/keyEvents.ts';
import { getFolders } from '../../../lib/model.ts';
import { collapseGroup, expandGroup, toggleGroup } from '../../../stores/folders.ts';
import { selectFromList } from '../../../stores/navigation.ts';
import { viewerStore, type ViewerState } from '../../../stores/viewer.ts';
import { getLineId, getTreeMove, isTreeKey, type TreeLine } from '../utils/treeLines.ts';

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

/** What moves the focus from elsewhere: the open story, and the asks to scroll to it or to a folder. */
type Reveal = { currentStory: string | null } & Pick<ViewerState, 'revealCount' | 'revealFolder'>;

export const useTreeFocus = (lines: readonly TreeLine[], { currentStory, revealCount, revealFolder }: Reveal) => {
  const [focusedId, setFocusedId] = useState<string | null>(null);
  const listRef = useRef<HTMLElement>(null);
  const ids = lines.map(getLineId);
  // NOTE: the line with the Tab stop is the last one the keyboard was on, else the open story's, else the first.
  const tabbableId = [focusedId, currentStory && `s:${currentStory}`, ids[0]].find((id) => !!id && ids.includes(id));

  const focusLine = (at: number): void => {
    const line = lines[at];
    if (!line || !listRef.current) return;
    const id = getLineId(line);
    const el = listRef.current.querySelector<HTMLElement>(`[data-line="${CSS.escape(id)}"]`);
    if (!el) return;
    setFocusedId(id);
    el.focus({ preventScroll: true });
    revealIn(listRef.current, el);
    // NOTE: the selection follows the focus, as J and K. The list stays open for the next arrow.
    if (line.type === 'story') selectFromList(line.item.key, viewerStore.get().isListOpen);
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
  }, [revealCount]);

  // NOTE: the crumbs scroll to the first story filed under a folder, with its heading at the top.
  useLayoutEffect(() => {
    const list = listRef.current;
    if (!list || !revealFolder) return;
    const heading = [...list.querySelectorAll<HTMLElement>('.group-title[data-title]')].find((el) =>
      isInsideFolder(el.dataset.title ?? '', revealFolder.path),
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
  }, [revealFolder]);

  return { listRef, tabbableId, handleKeyDown, handleFocus };
};
