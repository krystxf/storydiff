import { Shape } from '@storydiff/ui/react';

import { useViewer } from '../../../hooks/useViewer.ts';
import { getModel } from '../../../stores/viewer.ts';
import { getEmptyText } from '../utils/emptyText.ts';

/** What the stage says when no story is open. */
export const StageEmpty = () => {
  const filter = useViewer((state) => state.filter);
  const { title, text } = getEmptyText(getModel(), filter);
  return (
    <>
      <Shape />
      <strong>{title}</strong>
      <span>{text}</span>
    </>
  );
};
