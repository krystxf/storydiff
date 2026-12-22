import type { ReactNode } from 'react';

import { Scrollbar } from './Scrollbar.tsx';

type Props = {
  /** The layers, drawn over each other on the canvas the viewport moves and scales. */
  children: ReactNode;
  /** What sits over the canvas (the swipe's divider). */
  over?: ReactNode;
};

/** One pane of the stage: the story's page, with its canvas and scrollbars. */
export const StagePane = ({ children, over }: Props) => (
  <div className="pane">
    <div className="canvas">{children}</div>
    <Scrollbar axis="x" />
    <Scrollbar axis="y" />
    {over}
  </div>
);
