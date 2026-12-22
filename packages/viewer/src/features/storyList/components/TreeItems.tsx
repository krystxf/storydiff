// The lines of the story tree. They are treeitems, not buttons: a WAI-ARIA tree needs its items to be
// treeitems, with the keyboard handled by the tree (StoryTree.tsx).
import { memo, type CSSProperties } from 'react';
import { ComponentIcon, FolderIcon, WarningIcon } from '../../../components/Icons.tsx';
import { Shape } from '../../../components/Shape.tsx';
import { Tip } from '../../../components/Tip.tsx';
import { formatIssuesText, formatNumber } from '../../../lib/format.ts';
import { getIssueCount, getNewIssueCount, getStoryId, getWorst, type Item } from '../../../lib/model.ts';
import { getModel, selectFromList, toggleGroup } from '../../../stores/viewer.ts';

/** Where a line sits in the tree, for assistive technology, and whether it has the Tab stop. */
export type LinePlace = { lineId: string; isTabbable: boolean; level: number; position: number; size: number };

const getDepthStyle = (depth: number): CSSProperties => ({ '--depth': String(depth) }) as CSSProperties;

type BadgeProps = { item: Item };

/** A warning sign and a count after a story's name, in the error tone when some of it is new. */
const A11yBadge = ({ item }: BadgeProps) => {
  const count = getIssueCount(item);
  if (!count) return null;
  return (
    <Tip tip={formatIssuesText(item)}>
      <span className="a11y-badge" role="img" aria-label={formatIssuesText(item)} data-new={getNewIssueCount(item) > 0 ? '' : undefined}>
        <WarningIcon />
        {String(count)}
      </span>
    </Tip>
  );
};

type StoryRowProps = LinePlace & {
  item: Item;
  depth: number;
  isCurrent: boolean;
  isViewed: boolean;
  isRejected: boolean;
  sub: string;
};

/** A story: its result's shape where Storybook has the bookmark, then the name and what changed. */
export const StoryRow = memo(
  ({ lineId, isTabbable, level, position, size, item, depth, isCurrent, isViewed, isRejected, sub }: StoryRowProps) => {
    const worst = getWorst(getModel(), item);
    const handleClick = (): void => selectFromList(item.key);
    return (
      // eslint-disable-next-line jsx-a11y-x/click-events-have-key-events -- the tree handles the keys of its items (StoryTree.tsx).
      <div
        role="treeitem"
        data-line={lineId}
        tabIndex={isTabbable ? 0 : -1}
        aria-level={level}
        aria-posinset={position}
        aria-setsize={size}
        aria-selected={isCurrent}
        aria-current={isCurrent ? 'true' : 'false'}
        className="row"
        data-key={item.key}
        data-story={getStoryId(item)}
        data-status={worst.status}
        data-viewed={isViewed ? '' : undefined}
        data-rejected={isRejected ? '' : undefined}
        style={getDepthStyle(depth)}
        onClick={handleClick}
      >
        <Shape status={worst.status} />
        <span className="title-line">
          <span className="name">{item.name}</span>
          <span className="sub">{sub}</span>
          <A11yBadge item={item} />
        </span>
      </div>
    );
  },
);

type GroupRowProps = LinePlace & {
  path: string;
  name: string;
  depth: number;
  isComponent: boolean;
  count: number;
  isExpanded: boolean;
};

/** A folder or a component: it opens and closes, and says how many stories are in it. */
export const GroupRow = memo(
  ({ lineId, isTabbable, level, position, size, path, name, depth, isComponent, count, isExpanded }: GroupRowProps) => {
    const handleClick = (): void => toggleGroup(path);
    return (
      // eslint-disable-next-line jsx-a11y-x/click-events-have-key-events -- the tree handles the keys of its items (StoryTree.tsx).
      <div
        // eslint-disable-next-line jsx-a11y-x/role-has-required-aria-props -- ARIA 1.2 requires no aria-selected on a treeitem; a group is never selected.
        role="treeitem"
        data-line={lineId}
        tabIndex={isTabbable ? 0 : -1}
        aria-level={level}
        aria-posinset={position}
        aria-setsize={size}
        aria-expanded={isExpanded}
        className={`group-title group-toggle ${isComponent ? 'tree-component' : 'tree-folder'}`}
        data-title={path}
        style={getDepthStyle(depth)}
        onClick={handleClick}
      >
        <span className="chevron" aria-hidden="true" />
        <span className="tree-icon" aria-hidden="true">
          {isComponent ? <ComponentIcon /> : <FolderIcon />}
        </span>
        <span className="group-name">{name}</span>
        <span className="group-count">{formatNumber(count)}</span>
      </div>
    );
  },
);
