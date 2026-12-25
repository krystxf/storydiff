// The viewer: the story list, and the open story (its head, the toolbar, the stage, the accessibility
// panel and the foot), with the command menu, the dialogs and the shortcuts sheet over them. When a
// review ends, all of it gives way to the end screen.

import { cn, TooltipProvider } from '@storydiff/ui/react';
import { useEffect, type MouseEvent } from 'react';

import { Hint } from '../components/Hint.tsx';
import { A11yPanel } from '../features/a11y/components/A11yPanel.tsx';
import { CaptureNotice } from '../features/captureErrors/components/CaptureNotice.tsx';
import { CommandMenu } from '../features/commandMenu/components/CommandMenu.tsx';
import { UnreadableReview } from '../features/discussion/components/UnreadableReview.tsx';
import { startCommentReview } from '../features/review/api/commentReview.ts';
import { startLatestReport } from '../features/review/api/latestReport.ts';
import { startReview } from '../features/review/api/reviewClient.ts';
import { ApproveAllDialog } from '../features/review/components/ApproveAllDialog.tsx';
import { CarriedNotice } from '../features/review/components/CarriedNotice.tsx';
import { CommentDialog } from '../features/review/components/CommentDialog.tsx';
import { RejectDialog } from '../features/review/components/RejectDialog.tsx';
import { ReviewEnd } from '../features/review/components/ReviewEnd.tsx';
import { SaveFailure } from '../features/review/components/SaveFailure.tsx';
import { SubmitDialog } from '../features/review/components/SubmitDialog.tsx';
import { ShortcutsSheet } from '../features/shortcuts/components/ShortcutsSheet.tsx';
import { KeyboardNotice } from '../features/stage/components/KeyboardNotice.tsx';
import { Stage } from '../features/stage/components/Stage.tsx';
import { StageFoot, selectHasFoot } from '../features/stage/components/StageFoot.tsx';
import { StoryHeader } from '../features/storyHeader/components/StoryHeader.tsx';
import { Sidebar } from '../features/storyList/components/Sidebar.tsx';
import { Toolbar } from '../features/toolbar/components/Toolbar.tsx';
import { useViewer } from '../hooks/useViewer.ts';
import { followLink, syncFromStorage } from '../stores/report.ts';
import { getCurrent } from '../stores/selectors.ts';
import { viewerStore, type ViewerState } from '../stores/viewer.ts';
import { setListOpen } from '../stores/viewSwitches.ts';
import { useShortcuts } from './useShortcuts.ts';

/** The open story in the link: its key, and the compare mode when it is not the default. */
const formatHash = (state: ViewerState): string => {
  const item = getCurrent(state);
  if (!item) return '';
  const hasMode = item.status === 'changed' && state.mode !== '2up';
  return `#${encodeURIComponent(item.key)}${hasMode ? `:${state.mode}` : ''}`;
};

const selectApp = (state: ViewerState) => ({
  // NOTE: while the page leaves, its address has the decisions, for Back. When it stays, the link is written again.
  hash: state.isLeaving ? '' : formatHash(state),
  hasStory: !!state.key,
  hasFoot: selectHasFoot(state),
  isA11yOpen: state.isA11yOpen && !!state.key,
  isSidebarHidden: state.isSidebarHidden,
  isListOpen: state.isListOpen,
  isEnded: !!state.review?.ended,
});

// NOTE: a click anywhere in the story closes the drawer (on a phone), but the buttons that open it.
const handleDetailClick = (event: MouseEvent<HTMLElement>): void => {
  if (event.target instanceof Element && !event.target.closest('#show-list, #show-capture-errors')) setListOpen(false);
};

export const App = () => {
  const app = useViewer(selectApp);
  useShortcuts();

  // NOTE: delayed, so that a held J writes once: Safari throws at more than 100 writes in 10 seconds.
  // A link opened meanwhile stays: its hashchange comes after.
  useEffect(() => {
    const before = location.hash;
    const timer = setTimeout(() => {
      if (app.hash && before !== app.hash && location.hash === before) history.replaceState(null, '', app.hash);
    }, 150);
    return () => clearTimeout(timer);
  }, [app.hash]);
  // NOTE: a link pasted into the address bar (or Back and Forward) changes only the hash: the page stays.
  useEffect(() => {
    const handleHashChange = (): void => followLink(location.hash);
    window.addEventListener('hashchange', handleHashChange);
    return () => window.removeEventListener('hashchange', handleHashChange);
  }, []);

  useEffect(() => (viewerStore.get().review?.kind === 'comment' ? startCommentReview() : startReview()), []);
  useEffect(startLatestReport, []);
  // NOTE: the same report open in two tabs: what one marks or collapses shows in the other.
  useEffect(() => {
    window.addEventListener('storage', syncFromStorage);
    return () => window.removeEventListener('storage', syncFromStorage);
  }, []);

  if (app.isEnded) return <ReviewEnd />;
  return (
    <TooltipProvider>
      <div className={cn('app', app.isSidebarHidden && 'focused', app.isListOpen && 'list-open')} id="app">
        <Sidebar />
        {/* oxlint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-noninteractive-element-interactions -- a click beside the open story list closes it, as Escape does from the keyboard. */}
        <main
          className={cn('detail', (!app.hasStory || !app.hasFoot) && 'no-foot', app.isA11yOpen && 'with-a11y')}
          id="detail"
          onClick={handleDetailClick}
        >
          <div className="notices">
            <SaveFailure />
            <CarriedNotice />
            <CaptureNotice />
            <UnreadableReview />
          </div>
          <StoryHeader />
          <Toolbar />
          <Stage />
          <KeyboardNotice />
          <A11yPanel />
          <StageFoot />
        </main>
      </div>
      <CommandMenu />
      <RejectDialog />
      <SubmitDialog />
      <ApproveAllDialog />
      <CommentDialog />
      <ShortcutsSheet />
      <Hint />
    </TooltipProvider>
  );
};
