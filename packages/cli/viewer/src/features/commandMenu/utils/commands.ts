// What the command menu offers, given the page's state: filters, compare modes and layers, the view,
// the review, the seed colors, and the stories. The order is the menu's.

import { capitalize, formatNumber, formatStoryName } from '../../../lib/format.ts';
import { STATUSES, STATUS_LABEL, countStoriesOf, getToReview, getVariants } from '../../../lib/model.ts';
import { getShortcutHint } from '../../../lib/shortcuts.ts';
import {
  MODES,
  SEEDS,
  askApproveAll,
  askComment,
  askReject,
  askSubmit,
  clearViewed,
  copyApproval,
  getCurrent,
  getMessage,
  getModel,
  getStoryState,
  hasUndecided,
  isDiffShown,
  isViewed,
  openStory,
  setA11yOpen,
  setDiff,
  setFilter,
  setFlash,
  setFocusDiff,
  setLive,
  setMode,
  setSeed,
  setTheme,
  stepStory,
  toggleSidebar,
  goToNextUnviewed,
  markViewed,
  withdrawApproval,
  type ViewerState,
} from '../../../stores/viewer.ts';
import { viewport } from '../../../stores/viewport.ts';
import type { Command } from './commandSearch.ts';

const getFilterCommands = (): Command[] => {
  const { withIssues, count, storyCount } = getModel();
  return [
    {
      id: 'show:all',
      group: 'Show',
      label: 'All stories',
      run: () => setFilter('all'),
      hint: formatNumber(storyCount),
      keywords: 'filter everything reset',
    },
    ...(withIssues.length
      ? [
          {
            id: 'show:a11y',
            group: 'Show',
            label: 'Stories with accessibility issues',
            run: () => setFilter('a11y'),
            hint: formatNumber(countStoriesOf(withIssues)),
            keywords: 'filter a11y axe violations',
          } as const,
        ]
      : []),
    ...STATUSES.filter((status) => count[status] > 0).map((status): Command => ({
      id: `show:${status}`,
      group: 'Show',
      label: `${STATUS_LABEL[status]} stories`,
      run: () => setFilter(status),
      hint: formatNumber(count[status]),
      status,
      keywords: `filter only ${status}`,
    })),
  ];
};

const getCompareCommands = (state: ViewerState): Command[] => {
  const item = getCurrent(state);
  const modes =
    item?.status === 'changed'
      ? MODES.map((mode): Command => ({
          id: `mode:${mode.id}`,
          group: 'Compare',
          label: mode.label,
          run: () => setMode(mode.id),
          hint: getShortcutHint(mode.shortcut),
          keywords: 'view mode',
        }))
      : [];
  if (!isDiffShown(state, item)) return modes;
  return [
    ...modes,
    {
      id: 'diff',
      group: 'Compare',
      label: state.isDiffOn ? 'Hide the changed pixels' : 'Show the changed pixels',
      run: () => setDiff(!state.isDiffOn),
      hint: getShortcutHint('diff'),
      keywords: 'diff differences highlight green overlay',
    },
    {
      id: 'focus-diff',
      group: 'Compare',
      label: state.isFocusDiffOn ? 'Stop focusing on the changes' : 'Focus on the changes',
      run: () => setFocusDiff(!state.isFocusDiffOn),
      hint: getShortcutHint('focusDiff'),
      keywords: 'diff differences dim crosshair',
    },
    {
      id: 'flash',
      group: 'Compare',
      label: state.isFlashOn ? 'Stop flashing the changes' : 'Flash the changes',
      run: () => setFlash(!state.isFlashOn),
      hint: getShortcutHint('flash'),
      keywords: 'diff differences blink strobe lightning',
    },
  ];
};

const getStoryCommands = (state: ViewerState): Command[] => {
  const item = getCurrent(state);
  if (!item) return [];
  const isReview = !!state.review;
  const hasDecision = isReview ? getToReview(getModel(), item).length > 0 : item.status !== 'unchanged';
  const isOn = isReview ? getStoryState(state, item) === 'approved' : isViewed(state, item);
  const viewedLabel = isReview ? (isOn ? 'Withdraw approval' : 'Approve this story') : isOn ? 'Mark as not viewed' : 'Mark as viewed';
  const themes = getVariants(getModel(), item).filter((v) => v.key !== item.key);
  return [
    {
      id: 'a11y',
      group: 'View',
      label: state.isA11yOpen ? 'Hide accessibility issues' : 'Show accessibility issues',
      run: () => setA11yOpen(!state.isA11yOpen),
      hint: getShortcutHint('a11y'),
      keywords: 'a11y axe panel',
    },
    {
      id: 'actual-size',
      group: 'View',
      label: 'Actual size',
      run: viewport.showActualSize,
      hint: getShortcutHint('actualSize'),
      keywords: 'zoom reset 100%',
    },
    ...(viewport.getSnapshot().isFitOffered
      ? [{ id: 'fit', group: 'View', label: 'Fit to the window', run: viewport.fitView, keywords: 'zoom whole' } as const]
      : []),
    ...themes.map((v): Command => ({
      id: `theme:${v.theme}`,
      group: 'View',
      label: `${capitalize(v.theme)} theme`,
      run: () => setTheme(v.theme),
      hint: getShortcutHint('theme'),
      status: v.status,
      keywords: 'theme mode appearance',
    })),
    { id: 'zoom-in', group: 'View', label: 'Zoom in', run: () => viewport.stepZoom(1), hint: getShortcutHint('zoomIn') },
    { id: 'zoom-out', group: 'View', label: 'Zoom out', run: () => viewport.stepZoom(-1), hint: getShortcutHint('zoomOut') },
    { id: 'next', group: 'View', label: 'Next story', run: () => stepStory(1), hint: getShortcutHint('next') },
    { id: 'prev', group: 'View', label: 'Previous story', run: () => stepStory(-1), hint: getShortcutHint('prev') },
    ...(hasDecision
      ? [
          {
            id: 'viewed',
            group: 'Review',
            label: viewedLabel,
            run: isReview && isOn ? withdrawApproval : markViewed,
            ...(!(isReview && isOn) && { hint: getShortcutHint('viewed') }),
            keywords: 'seen done check local approve',
          } as const,
        ]
      : []),
  ];
};

const getReviewCommands = (state: ViewerState): Command[] => {
  const { review } = state;
  const item = getCurrent(state);
  const isUndecided = hasUndecided(state);
  const commands: Command[] = [];
  if (isUndecided) {
    commands.push({
      id: 'next-open',
      group: 'Review',
      label: review ? 'Next undecided story' : 'Next story not viewed',
      run: goToNextUnviewed,
      hint: getShortcutHint('nextOpen'),
      keywords: 'unviewed unapproved undecided remaining todo',
    });
  }
  if (review && !review.ended) {
    if (item && getToReview(getModel(), item).length) {
      commands.push({
        id: 'reject',
        group: 'Review',
        label: getStoryState(state, item) === 'rejected' ? 'Edit the rejection' : 'Reject this story',
        run: () => askReject(item),
        hint: getShortcutHint('reject'),
        keywords: 'decline wrong fail',
      });
      if (review.kind === 'comment' && getStoryState(state, item) !== 'rejected')
        commands.push({
          id: 'comment',
          group: 'Review',
          label: getMessage(state, item) ? 'Edit your comment' : 'Comment on this story',
          run: () => askComment(item),
          hint: getShortcutHint('comment'),
          keywords: 'message say note',
        });
    }
    if (isUndecided)
      commands.push({
        id: 'approve-all',
        group: 'Review',
        label: 'Approve all undecided stories',
        run: askApproveAll,
        keywords: 'everything',
      });
    commands.push({ id: 'submit', group: 'Review', label: 'Submit review', run: askSubmit, keywords: 'send finish done decisions' });
  }
  if (!review && getModel().visual.some((v) => isViewed(state, v)))
    commands.push({ id: 'clear-viewed', group: 'Review', label: 'Clear my viewed marks', run: clearViewed, keywords: 'reset unview' });
  return commands;
};

const getPageCommands = (state: ViewerState): Command[] => {
  const item = getCurrent(state);
  const { meta } = getModel();
  return [
    ...(meta.live
      ? [
          {
            id: 'live',
            group: 'View',
            label: state.isLiveOn ? 'Show static snapshots' : 'Make stories interactive',
            run: () => setLive(!state.isLiveOn),
            hint: getShortcutHint('live'),
            keywords: 'live interactive storybook snapshot',
          } as const,
        ]
      : []),
    {
      id: 'sidebar',
      group: 'View',
      label: state.isSidebarHidden ? 'Show the story list' : 'Hide the story list',
      run: toggleSidebar,
      hint: getShortcutHint('sidebar'),
      keywords: 'focus fullscreen big sidebar',
    },
    ...(item?.status === 'changed' && meta.approvals && !state.review
      ? [
          {
            id: 'copy-approval',
            group: 'View',
            label: 'Copy the approval comment',
            run: () => void copyApproval(),
            keywords: 'approve',
          } as const,
        ]
      : []),
    ...SEEDS.map((seed): Command => ({
      id: `seed:${seed.hue}`,
      group: 'Color',
      label: seed.label,
      run: () => setSeed(seed.hue),
      keywords: 'theme palette seed',
      tone: `oklch(60% 0.17 ${seed.hue})`,
    })),
    ...getModel().browsable.map((story): Command => ({
      id: `story:${story.key}`,
      group: 'Stories',
      label: formatStoryName(story),
      run: () => openStory(story.key),
      hint: `${story.theme}, ${STATUS_LABEL[story.status].toLowerCase()}`,
      status: story.status,
      keywords: story.theme,
    })),
  ];
};

/** Everything the menu can do now, before the query. */
export const getCommands = (state: ViewerState): Command[] => [
  ...getFilterCommands(),
  ...getCompareCommands(state),
  ...getStoryCommands(state),
  ...getReviewCommands(state),
  ...getPageCommands(state),
];
