// What reaches the page from outside: the report it opens with, the story in its link, and what another tab
// of the browser stored.

import { createModel, getNearest, getStoryLooks, getVariants, type Item, type ReportData } from '../lib/model.ts';
import type { ReviewDataResult } from '../lib/reviewData.ts';
import { getPlainHash, keepLooks, readDraft } from '../lib/reviewDraft.ts';
import { getStored, getStoredKey, getStoredSet } from '../lib/storage.ts';
import { getCollapsedKey, keepCollapsedFor, readCollapsed } from './folders.ts';
import { openCapture, openFirstUndecided, resetFilters, setStarting } from './navigation.ts';
import { getShown, hasUndecided } from './selectors.ts';
import { createInitialState, getModel, setReport, viewerStore, type CompareMode } from './viewer.ts';
import { isCompareMode, setMode } from './viewSwitches.ts';

const { get, setState: set } = viewerStore;

/** Modes of older reports' links. */
const OLD_MODES: Readonly<Record<string, CompareMode>> = { side: '2up', diff: '2up' };

/** The link's story and mode, as written in it, without the decisions it may carry (lib/reviewDraft.ts). A link cut short (#story%) is read as it is. */
const decodeHash = (hash: string): string => {
  const text = getPlainHash(hash).replace(/^#/, '');
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
};

/** Read the report and the reader's saved settings, and open the story in the link (or the first). */
export const initViewer = (data: ReportData, reviewData: ReviewDataResult, hash: string): void => {
  // NOTE: added and removed stories never hold up a pull request, so only the changed ones are decided there.
  const isComment = !data.meta.review && reviewData.kind === 'data' && data.items.some((item) => item.status === 'changed' && item.look);
  const model = createModel(data, isComment ? ['changed'] : undefined);
  setReport(model, new Map(reviewData.kind === 'data' ? reviewData.data.decision.stories.map(({ key, state }) => [key, state]) : []));
  keepCollapsedFor(model);
  const isReview = isComment || !!model.meta.review;
  const carried = isComment ? readDraft(hash) : null;
  const draft = carried && keepLooks(carried, new Set(model.reviewStories.flatMap((item) => getStoryLooks(model, item))));
  set({
    ...createInitialState(),
    carried: draft,
    reviewData,
    theme: getStored('theme') || model.themes[0] || '',
    device: getStored('device') || model.devices[0] || '',
    isA11yOpen: getStored('a11y') === '1',
    isDiffOn: getStored('diff') !== '0',
    isLiveOn: !!model.meta.live && getStored('live') !== '0',
    collapsed: readCollapsed(),
    viewed: isReview ? new Set(draft?.approved) : getStoredSet('viewed'),
    review: isReview
      ? {
          kind: isComment ? 'comment' : 'cli',
          rejected: draft?.rejected ?? {},
          messages: draft?.messages ?? {},
          changedSince: new Set(),
          ended: null,
          error: '',
          failure: null,
          isWaiting: false,
        }
      : null,
  });
  const link = readLink(hash);
  // NOTE: with no link, the first story, in the theme and on the device the reader last looked at when it has them.
  const first = model.browsable[0];
  const start = link.item ?? (first && getNearest(get(), getVariants(model, first)));
  if (start?.status === 'changed' && link.mode) set({ compareMode: link.mode });
  // NOTE: the old Differences view.
  if (link.isOldDiff) set({ isDiffOn: true });
  openCapture(start?.key ?? null);
  setStarting(!!model.meta.review && !link.item);
  if (isComment && !link.item && hasUndecided(get())) openFirstUndecided();
};

/** What a link asks for: its story, and the compare mode when it says one. */
const readLink = (hash: string): { item: Item | null; mode: CompareMode | null; isOldDiff: boolean } => {
  const [key = '', asked = ''] = decodeHash(hash).split(':');
  const mode = OLD_MODES[asked] ?? asked;
  return { item: getModel().byKey.get(key) ?? null, mode: isCompareMode(mode) ? mode : null, isOldDiff: asked === 'diff' };
};

/** A link pasted into the open report (the hash changed): open its story, in its mode, unless it is open already.
 *  A story the filters hide shows them all again. */
export const followLink = (hash: string): void => {
  const { item, mode } = readLink(hash);
  if (!item) return;
  if (item.key !== get().key) {
    if (!getShown().some((shown) => shown.key === item.key)) resetFilters();
    openCapture(item.key);
  }
  if (item.status === 'changed') setMode(mode ?? '2up');
};

/** Another tab changed what this one shows from storage: the viewed marks (in a file) or the collapsed sections. */
export const syncFromStorage = (event: StorageEvent): void => {
  const key = getStoredKey(event);
  if (key === 'viewed' && !get().review) set({ viewed: getStoredSet('viewed') });
  if (key === getCollapsedKey()) set({ collapsed: getStoredSet(getCollapsedKey()) });
};
