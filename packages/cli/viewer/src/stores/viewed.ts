// V and its button: mark a capture as viewed (in a file) or approve a story (in a review), and take it back.

import { formatStoryName } from '../lib/format.ts';
import { getStoryLooks, type Item } from '../lib/model.ts';
import { updateStoredSet } from '../lib/storage.ts';
import { showHint } from './hint.ts';
import { requestReview } from './review.ts';
import { getCurrent, getStoryState, isViewed } from './selectors.ts';
import { getModel, viewerStore } from './viewer.ts';

const { get, setState: set } = viewerStore;

/** Change the viewed marks; newest last, so that old reports' marks drop off the front. */
const updateViewed = (update: (viewed: Set<string>) => void): void => {
  const { list, isSaved } = updateStoredSet('viewed', { fallback: get().viewed, keep: 3000, update });
  set({ viewed: list, canKeepViewed: isSaved });
};

/** Approve a story in all its themes (in a review) or mark a capture as viewed (in a file), or take that back. */
const setViewed = (item: Item | null, isOn: boolean): void => {
  if (!item) return;
  if (get().review) {
    const looks = getStoryLooks(getModel(), item);
    if (!looks.length) return;
    void requestReview({
      send: ({ decide }) => decide(looks, isOn ? { verdict: 'approved' } : null),
      what: isOn ? `${formatStoryName(item)} was not approved` : `The approval of ${formatStoryName(item)} was not withdrawn`,
      ...(isOn && { moveOn: { item, wanted: 'approved' } }),
    });
    return;
  }
  const { look } = item;
  if (!look) return;
  updateViewed((viewed) => {
    viewed.delete(look);
    if (isOn) viewed.add(look);
  });
};
/** V: approve the open story (in a review); mark the capture on screen, or take the mark off (in a file).
 *  NOTE: an approval is a decision: pressed once too often, or on a story approved in an earlier run, V leaves it. */
export const markViewed = (): void => {
  const state = get();
  const item = getCurrent();
  if (!state.review) setViewed(item, !(item && isViewed(state, item)));
  else if (getStoryState(state, item) !== 'approved') setViewed(item, true);
  else showHint('This story is approved already. Press N for the next undecided story, or Withdraw to take the approval back.');
};
export const withdrawApproval = (): void => {
  if (getStoryState(get(), getCurrent()) === 'approved') setViewed(getCurrent(), false);
};
export const clearViewed = (): void => {
  updateViewed((viewed) => getModel().visual.forEach((item) => item.look && viewed.delete(item.look)));
};
