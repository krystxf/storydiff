import { Avatar, CheckIcon, CommentIcon, CrossIcon, MinusIcon } from '@storydiff/ui/react';

import { reviewersOf, type Reviewer } from '../../../../../src/review-data.ts';
import { formatNumber } from '../../../lib/format.ts';
import { getStoryId } from '../../../lib/model.ts';
import { getModel, viewerStore } from '../../../stores/viewer.ts';
import { getAvatar } from '../utils/discussion.ts';

const formatVerdicts = ({ approved, rejected, isCounting }: Reviewer): string => {
  if (!isCounting) return 'does not count';
  const parts = [...(approved ? [`${formatNumber(approved)} approved`] : []), ...(rejected ? [`${formatNumber(rejected)} rejected`] : [])];
  return parts.join(', ') || 'no verdict on how it looks now';
};

const VerdictIcon = ({ approved, rejected, isCounting }: Reviewer) => {
  if (rejected) return <CrossIcon className="size-4 shrink-0 line-icon text-destructive" />;
  if (approved) return <CheckIcon className="size-4 shrink-0 line-icon text-on-added-container" />;
  return isCounting ? <CommentIcon className="size-4 shrink-0 line-icon" /> : <MinusIcon className="size-4 shrink-0 line-icon" />;
};

/** Who reviewed the pull request, what stands of their verdicts, and the reviews that cannot be read. */
export const Reviewers = () => {
  const { reviewData } = viewerStore.get();
  if (reviewData.kind !== 'data') return null;
  const { data } = reviewData;
  const { stories, unreadable, hasAllComments } = data.decision;
  const { byKey } = getModel();
  const reviewers = reviewersOf(stories, (key) => {
    const item = byKey.get(key);
    return item ? getStoryId(item) : key;
  });
  if (!reviewers.length && !unreadable.length && hasAllComments) return null;
  return (
    <details open className="px-3 pb-3 text-xs text-on-surface-variant" id="reviewers">
      <summary className="cursor-pointer rounded-sm font-semibold text-on-surface">Reviewers</summary>
      {/* oxlint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- many reviewers scroll, so the keyboard must reach them. */}
      <div className="max-h-[20vh] overflow-y-auto" tabIndex={0} role="group" aria-label="Reviewers">
        <ul className="m-0 list-none p-0">
          {reviewers.map((reviewer) => (
            <li key={reviewer.login} className="flex items-center gap-2 pt-2">
              <Avatar size="small" login={reviewer.login} src={getAvatar(data, reviewer.avatar)} alt="" />
              <a className="truncate font-semibold text-on-surface" href={reviewer.profile} target="_blank" rel="noopener noreferrer">
                {reviewer.login}
              </a>
              <VerdictIcon {...reviewer} />
              <span>{formatVerdicts(reviewer)}</span>
            </li>
          ))}
          {unreadable.map(({ comment, reason }) => (
            <li key={comment.url} className="pt-2 wrap-anywhere">
              <a className="text-primary" href={comment.url} target="_blank" rel="noopener noreferrer">
                {`A review by ${comment.login}`}
              </a>
              {` does not count: ${reason}`}
            </li>
          ))}
        </ul>
        {hasAllComments ? null : (
          <p className="pt-2">
            There are too many comments to show here.{' '}
            <a
              className="text-primary"
              href={`${data.server}/${data.repository}/pull/${data.pullRequest}`}
              target="_blank"
              rel="noopener noreferrer"
            >
              Read them on the pull request
            </a>
          </p>
        )}
      </div>
    </details>
  );
};
