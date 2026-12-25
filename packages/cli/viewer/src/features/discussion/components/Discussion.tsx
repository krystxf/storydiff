// What was said about the open story on the pull request: under the list of stories, or above the story
// (useIsAboveStory). The text of a message is anyone's: it is shown as text.

import { Avatar, Badge } from '@storydiff/ui/react';

import { useViewer } from '../../../hooks/useViewer.ts';
import { capitalize, formatList, formatNumber } from '../../../lib/format.ts';
import { getToReview } from '../../../lib/model.ts';
import { getCurrent } from '../../../stores/selectors.ts';
import { getModel, viewerStore } from '../../../stores/viewer.ts';
import { formatUncounted, getAvatar, getBlocks, getRemarks } from '../utils/discussion.ts';

const formatTime = (time: number): string => new Date(time).toLocaleString('en-US', { dateStyle: 'medium', timeStyle: 'short' });

export const Discussion = () => {
  const item = useViewer(getCurrent);
  const { reviewData } = viewerStore.get();
  if (!item || reviewData.kind !== 'data') return null;
  const { data } = reviewData;
  const model = getModel();
  const themes = new Map(getToReview(model, item).map((v) => [v.key, v.theme]));
  const captures = data.decision.stories.filter(({ key }) => themes.has(key));
  const remarks = getRemarks(captures);
  const blocks = getBlocks(captures);
  if (!remarks.length && !blocks.length) return null;
  return (
    <details
      open
      className="my-2 max-h-[30vh] overflow-y-auto rounded-lg bg-surface-high text-sm open:min-h-24 *:focus-visible:-outline-offset-3"
      id="discussion"
    >
      <summary className="cursor-pointer rounded-lg px-3 py-2 font-semibold">
        {remarks.length ? `Comments on this story (${formatNumber(remarks.length)})` : 'Comments on this story'}
      </summary>
      {/* oxlint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- a long discussion scrolls, so the keyboard must reach it. */}
      <div className="flex flex-col gap-3 px-3 pb-3" tabIndex={0} role="group" aria-label="Discussion">
        {blocks.map((why) => (
          <p key={why} className="text-destructive">
            {why}
          </p>
        ))}
        {remarks.map((remark, n) => {
          const { comment, entry, keys } = remark;
          const uncounted = formatUncounted(remark);
          return (
            // NOTE: by index: a comment can say the same about a story twice, so nothing in it is unique.
            <article key={n} className="flex gap-3" data-verdict={entry.verdict}>
              <Avatar size="small" login={comment.login} src={getAvatar(data, comment.avatar)} alt="" />
              <div className="flex min-w-0 flex-col gap-1">
                <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-on-surface-variant">
                  <a className="font-semibold text-on-surface" href={comment.profile} target="_blank" rel="noopener noreferrer">
                    {comment.login}
                  </a>
                  <Badge variant={entry.verdict}>{capitalize(entry.verdict)}</Badge>
                  {uncounted ? <Badge variant="uncounted">{uncounted}</Badge> : null}
                  {keys.length < themes.size ? <span>{`${formatList(keys.map((key) => themes.get(key) ?? ''))} only`}</span> : null}
                  <a className="text-on-surface-variant" href={comment.url} target="_blank" rel="noopener noreferrer">
                    <time dateTime={new Date(comment.editedAt).toISOString()}>{formatTime(comment.editedAt)}</time>
                  </a>
                </p>
                {entry.message ? <p className="wrap-anywhere whitespace-pre-wrap">{entry.message}</p> : null}
              </div>
            </article>
          );
        })}
      </div>
    </details>
  );
};
