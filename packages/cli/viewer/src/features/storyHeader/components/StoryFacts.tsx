import { Shape } from '@storydiff/ui/react';

import { Tip } from '../../../components/Tip.tsx';
import { useViewer } from '../../../hooks/useViewer.ts';
import { formatIssuesText, formatNumber } from '../../../lib/format.ts';
import { STATUS_LABEL, getIssueCount, getNewIssueCount } from '../../../lib/model.ts';
import { getCurrent } from '../../../stores/selectors.ts';
import { getModel } from '../../../stores/viewer.ts';
import { setA11yOpen } from '../../../stores/viewSwitches.ts';

const handleShowIssues = (): void => setA11yOpen(true);

/** What happened to the story, and how much. (The theme is in the theme select, and sizes are not shown.) */
export const StoryFacts = () => {
  const item = useViewer(getCurrent);
  const { themes, visual, failedCount } = getModel();
  if (!item) return <p className="facts" id="story-facts" />;
  const hasOneTheme = themes.length < 2 && !!item.theme;
  const hasPixels = item.status === 'changed' && item.diffPixels != null;
  return (
    <p className="facts" id="story-facts">
      <span className="status" data-status={item.status}>
        <Shape data-status={item.status} />
        {STATUS_LABEL[item.status]}
      </span>
      {hasOneTheme ? <span>{`${item.theme} theme`}</span> : null}
      {hasPixels ? <span>{`${formatNumber(item.diffPixels ?? 0)} px differ (${((item.ratio ?? 0) * 100).toFixed(2)}%)`}</span> : null}
      {getIssueCount(item) > 0 ? (
        <Tip tip="Show the accessibility issues">
          <button type="button" className="a11y-fact" data-new={getNewIssueCount(item) > 0 ? '' : undefined} onClick={handleShowIssues}>
            {formatIssuesText(item)}
          </button>
        </Tip>
      ) : null}
      {visual.length === 0 && failedCount === 0 ? <span>No visual changes</span> : null}
    </p>
  );
};
