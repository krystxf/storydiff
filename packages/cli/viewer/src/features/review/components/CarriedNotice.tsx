import { Button, WarningIcon } from '@storydiff/ui/react';

import { useViewer } from '../../../hooks/useViewer.ts';
import { formatStoryCount } from '../../../lib/format.ts';
import { getStoryLooks } from '../../../lib/model.ts';
import { dropCarried } from '../../../stores/review.ts';
import { getModel } from '../../../stores/viewer.ts';

const handleDrop = (): void => {
  dropCarried();
  // The button is gone: the keyboard goes on in the story list.
  document.querySelector<HTMLElement>('[role="tree"] [tabindex="0"]')?.focus();
};

/** Over the open story: some decisions are not the reader's own. They came with the link, which anyone can write. */
export const CarriedNotice = () => {
  const carried = useViewer((state) => state.carried);
  if (!carried) return null;
  const model = getModel();
  const looks = new Set([...carried.approved, ...Object.keys(carried.rejected), ...Object.keys(carried.messages)]);
  const count = model.reviewStories.filter((item) => getStoryLooks(model, item).some((look) => looks.has(look))).length;
  if (!count) return null;
  return (
    <section className="notice" id="carried-notice" aria-label="Decisions from the link">
      <WarningIcon />
      <p>{`Decisions on ${formatStoryCount(count)} came with the link you opened. Check them before you post.`}</p>
      <Button id="drop-carried" onClick={handleDrop}>
        Drop them
      </Button>
    </section>
  );
};
