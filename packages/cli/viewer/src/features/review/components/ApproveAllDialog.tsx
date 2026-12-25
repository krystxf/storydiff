import { useViewer } from '../../../hooks/useViewer.ts';
// Approve all: it approves more than the list may show, so it says how many stories that is first.
import { formatStoryCount } from '../../../lib/format.ts';
import { approveAll, closeApproveAllAsk } from '../../../stores/reviewDialogs.ts';
import { countUndecided, formatEverywhere } from '../../../stores/selectors.ts';
import type { ViewerState } from '../../../stores/viewer.ts';
import { ConfirmDialog } from './ConfirmDialog.tsx';

const selectApproveAll = (state: ViewerState) =>
  state.isApproveAllAskOpen ? { isOpen: true, ...countUndecided(state) } : { isOpen: false, open: 0, hidden: 0 };

const formatTitle = (open: number): string => (open === 1 ? 'Approve the undecided story?' : `Approve all ${open} undecided stories?`);
const formatText = ({ open, hidden }: { open: number; hidden: number }): string => {
  const scope = `${open === 1 ? 'It' : 'Each'} is approved ${formatEverywhere()}.`;
  if (!hidden) return scope;
  return `${open === 1 ? 'The filter hides it now.' : `That includes ${formatStoryCount(hidden)} the filter hides now.`} ${scope}`;
};

export const ApproveAllDialog = () => {
  const { isOpen, open, hidden } = useViewer(selectApproveAll);
  return (
    <ConfirmDialog
      id="approve-all"
      isOpen={isOpen}
      title={formatTitle(open)}
      text={formatText({ open, hidden })}
      yes="Approve all"
      no="Keep reviewing"
      onYes={approveAll}
      onNo={closeApproveAllAsk}
      returnTo="approve-all"
    />
  );
};
