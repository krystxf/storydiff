// Opening stories and moving between them: from the list, through the filters and the search, in another theme or on
// another device, and to the next one that is not viewed or decided yet.

import {
  countStoriesOf,
  getChoices,
  getFolders,
  getNearest,
  getStoryId,
  getToReview,
  getVariants,
  isStatus,
  type Axis,
  type Item,
} from '../lib/model.ts';
import { setStored } from '../lib/storage.ts';
import { clearA11yFocus } from './a11yFocus.ts';
import { getFolderPaths, setCollapsedPaths } from './folders.ts';
import { showHint } from './hint.ts';
import { countUndecided, getCurrent, getShown, isDecided, isPassing, isUndecided } from './selectors.ts';
import { getModel, viewerStore, type Filter, type Mode } from './viewer.ts';
import { viewport } from './viewport.ts';

const { get, setState: set } = viewerStore;

const isFilter = (value: string): value is Filter => value === 'all' || value === 'a11y' || isStatus(value);

/** A review opened with no link: what was decided in an earlier run is not known yet, only with the first state. */
let isStarting = false;
export const setStarting = (isOn: boolean): void => {
  isStarting = isOn;
};

/** Show a capture. The view goes back to its base (Fit or 100%) and the accessibility outlines start over. The list
 *  closes (the drawer on a phone), unless the reader is still at work in it. */
const showCapture = (key: string | null, isListOpen = false): void => {
  isStarting = false;
  set({ hint: '' });
  const state = get();
  const item = key ? (getModel().byKey.get(key) ?? null) : null;
  const mode: Mode = item && item.status !== 'changed' ? 'single' : state.compareMode;
  viewport.resetToBase();
  clearA11yFocus();
  set({ key, mode, isListOpen, openCount: state.openCount + 1 });
};
/** The theme and the device to look at from now on: of a switch or a link, not of each story that opens. A story that
 *  changed in one theme only opens in it, and the next one is back in the chosen theme. */
export const keepChoice = ({ theme, device = get().device }: Pick<Item, Axis>): void => {
  setStored('theme', theme);
  setStored('device', device);
  set({ theme, device });
};

/** While a search is on: the story open when it began, and the last one it opened itself (as the open one left
 *  the matches). Cleared, the search goes back to the first, unless the reader chose another one meanwhile. */
let searchFrom: { key: string | null; opened: string | null } | null = null;

/** Open a capture chosen in the list: its row is already in view. Chosen in a search, it stays open after it. */
export const selectFromList = (key: string, isListOpen = false): void => {
  if (searchFrom) searchFrom.opened = null;
  showCapture(key, isListOpen);
};

/** Scroll a capture's row into view, opening its sections first. (A search shows every section: they stay as
 *  they are until it is cleared.) */
const revealCapture = (key: string | null): void => {
  const item = key ? getModel().byKey.get(key) : undefined;
  const closed = item && !get().query ? getFolderPaths(getFolders(item.title)).filter((path) => get().collapsed.has(path)) : [];
  if (closed.length) setCollapsedPaths(closed, false);
  set({ revealCount: get().revealCount + 1 });
};

/** Open a capture from elsewhere (J and K, the command menu, a link): its section opens and its row scrolls into view. */
export const openCapture = (key: string | null, isListOpen = false): void => {
  showCapture(key, isListOpen);
  revealCapture(key);
};

export const stepStory = (by: number): void => {
  const shown = getShown();
  const next = shown[shown.findIndex((item) => item.key === get().key) + by];
  if (next) openCapture(next.key);
};

export const setFilter = (filter: Filter): void => {
  set({ filter });
  const shown = getShown();
  if (!shown.some((item) => item.key === get().key)) openCapture(shown[0]?.key ?? null, get().isListOpen);
};
export const setFilterByName = (name: string): void => setFilter(isFilter(name) ? name : 'all');
export const setSearch = (text: string): void => {
  const query = text.trim().toLowerCase();
  const { key: keyBefore, query: queryBefore } = get();
  if (query && !queryBefore) searchFrom = { key: keyBefore, opened: keyBefore };
  set({ search: text, query });
  if (query) {
    setFilter(get().filter);
    if (searchFrom && get().key !== keyBefore) searchFrom.opened = get().key;
    return;
  }
  const back = searchFrom && (!keyBefore || keyBefore === searchFrom.opened) ? searchFrom.key : keyBefore;
  searchFrom = null;
  if (!back || !getShown().some((item) => item.key === back)) setFilter(get().filter);
  else if (back === keyBefore) revealCapture(back);
  else openCapture(back, get().isListOpen);
};
export const resetFilters = (): void => {
  searchFrom = null;
  set({ search: '', query: '' });
  setFilter('all');
};
/** Open a story from the command menu, showing every story first when the filters hide it. */
export const openStory = (key: string): void => {
  if (!getShown().some((item) => item.key === key)) resetFilters();
  openCapture(key);
};

/** Show the open story in another theme, or on another device. */
export const switchTo = (axis: Axis, value: string): void => {
  const item = getCurrent();
  const next = item && getChoices(getModel(), item, axis).find((v) => v[axis] === value);
  if (!next || next === item) return;
  keepChoice({ ...get(), [axis]: value });
  showCapture(next.key);
};
/** Show the open story in its next theme, or on the next device. */
export const switchToNext = (axis: Axis): void => {
  const item = getCurrent();
  if (!item) return;
  const all = getChoices(getModel(), item, axis);
  switchTo(axis, all[(all.indexOf(item) + 1) % all.length]?.[axis] ?? '');
};

/** Scroll the list to the first story filed under a folder path (the crumbs of the title). */
export const revealFolder = (path: readonly string[]): void => {
  const closed = getFolderPaths(path).filter((p) => get().collapsed.has(p));
  if (closed.length) setCollapsedPaths(closed, false);
  const isInside = (item: Item): boolean => {
    const own = getFolders(item.title);
    return path.every((name, n) => own[n] === name);
  };
  // NOTE: the folder can be filtered out; then every story shows again.
  if (!getShown().some(isInside)) resetFilters();
  if (!getShown().some(isInside)) return;
  set({ isListOpen: true, revealFolder: { path, count: (get().revealFolder?.count ?? 0) + 1 } });
};

/** The items after `at`, wrapping around to the ones before it. */
const rotateAfter = <T>(items: readonly T[], at: number): T[] => [...items.slice(at + 1), ...items.slice(0, Math.max(at, 0))];

/** Go to the next capture not viewed yet (in a file) or story not decided yet (in a review), wrapping around. */
export const goToNextUnviewed = (): void => (get().review ? goToNextUndecided() : goToNextUnviewedCapture());

/** A file: the next capture not viewed yet, in the list's order and each story's devices and themes in order. */
const goToNextUnviewedCapture = (): void => {
  const state = get();
  const item = getCurrent();
  const isOpen = (v: Item): boolean => v.status !== 'unchanged' && !isDecided(state, v) && v !== item && isPassing(state, v);
  const all = getShown().flatMap((story) => getVariants(getModel(), story));
  const next = rotateAfter(all, item ? all.indexOf(item) : -1).find(isOpen);
  if (next) return openCapture(next.key);
  showNothingOpen({
    isCurrentOpen: !!item && item.status !== 'unchanged' && !isDecided(state, item),
    hidden: countStoriesOf(getModel().visual.filter((v) => !isDecided(state, v) && !isPassing(state, v))),
  });
};

/** Why N stays: no story but the open one (`isCurrentOpen`) and those the filter hides (`hidden`) is left. */
const showNothingOpen = ({ isCurrentOpen, hidden }: { isCurrentOpen: boolean; hidden: number }): void => {
  const { review } = get();
  if (review?.ended) return;
  const [done, open] = review ? ['decided', 'undecided'] : ['viewed', 'unviewed'];
  const every = isCurrentOpen ? 'Every other story' : 'Every story';
  if (hidden)
    showHint(`${every} shown here is ${done}. The filter hides ${hidden === 1 ? `one ${open} story` : `${hidden} ${open} stories`}.`);
  else showHint(`${every} is ${done}.${review && !isCurrentOpen ? ' Press Submit review to send your decisions.' : ''}`);
};

/** Review mode: the next story in the list's order that still needs a decision, after the open one. It opens on
 *  a capture that needs the decision, the one in the current theme and on the current device when that is one. */
export const goToNextUndecided = (): void => {
  const item = getCurrent();
  const shown = getShown();
  openUndecided(rotateAfter(shown, item ? shown.findIndex((i) => getStoryId(i) === getStoryId(item)) : -1));
};
/** The review starts on the first story that needs a decision: the ones before it were approved in an earlier run. */
export const openFirstUndecided = (): void => {
  const state = get();
  const item = getCurrent(state);
  if (!item || !isUndecided(state, item) || isDecided(state, item)) openUndecided(getShown());
};
const openUndecided = (order: readonly Item[]): void => {
  const state = get();
  const next = order.find((i) => isUndecided(state, i));
  const current = getCurrent(state);
  if (!next) return showNothingOpen({ isCurrentOpen: !!current && isUndecided(state, current), hidden: countUndecided(state).hidden });
  const open = getToReview(getModel(), next).filter((v) => !isDecided(state, v));
  openCapture((getNearest(state, open) ?? next).key);
};
/** The first state of a review is here: only now is it known where the review starts. */
export const openFirstWhenStarting = (): void => {
  if (isStarting) {
    isStarting = false;
    openFirstUndecided();
  }
};
