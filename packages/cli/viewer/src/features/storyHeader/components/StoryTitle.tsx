import { Fragment } from 'react';

import { Tip } from '../../../components/Tip.tsx';
import { useViewer } from '../../../hooks/useViewer.ts';
import { getFolders } from '../../../lib/model.ts';
import { revealFolder } from '../../../stores/navigation.ts';
import { getCurrent } from '../../../stores/selectors.ts';
import { getModel } from '../../../stores/viewer.ts';

/** The story's title. Each folder of it is a crumb: it scrolls the list to the first story inside it. */
export const StoryTitle = () => {
  const item = useViewer(getCurrent);
  if (!item) {
    const { browsable, failedCount } = getModel();
    return <h2 id="story-title">{browsable.length ? 'No story selected' : failedCount ? 'Nothing to compare' : 'No visual changes'}</h2>;
  }
  const parts = getFolders(item.title);
  return (
    <h2 id="story-title">
      <span className="component">
        {parts.map((name, n) => {
          const path = parts.slice(0, n + 1);
          return (
            <Fragment key={path.join('/')}>
              {n > 0 ? ' / ' : null}
              <Tip tip={`Show ${path.join(' / ')} in the list`}>
                <button type="button" className="crumb" onClick={() => revealFolder(path)}>
                  {name}
                </button>
              </Tip>
            </Fragment>
          );
        })}
        {' › '}
      </span>
      {item.name}
    </h2>
  );
};
