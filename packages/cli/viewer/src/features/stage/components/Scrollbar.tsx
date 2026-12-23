// A pane's scrollbar, drawn while the story is zoomed in beyond the pane on an axis. The story moves by
// its transform; the thumb stands for where it is within the range the clamp allows. The viewport
// sizes and places the thumb (stores/viewport.ts); dragging it or pressing the track moves the story.

import { useRef, type PointerEvent } from 'react';

import type { Axis } from '../../../lib/zoom.ts';
import { viewport } from '../../../stores/viewport.ts';

type Props = { axis: Axis };
type ThumbDrag = { from: number; at: number; range: number };

const getClient = (event: PointerEvent, axis: Axis): number => (axis === 'x' ? event.clientX : event.clientY);
const getPane = (element: Element): HTMLElement | null => element.closest<HTMLElement>('.pane');

export const Scrollbar = ({ axis }: Props) => {
  const dragRef = useRef<ThumbDrag | null>(null);

  const moveAlong = (delta: number): void => {
    const at = viewport.getPosition();
    viewport.moveTo(axis === 'x' ? { x: at.x + delta, y: at.y } : { x: at.x, y: at.y + delta });
  };

  const handleThumbDown = (event: PointerEvent<HTMLSpanElement>): void => {
    if (event.button !== 0) return;
    event.preventDefault();
    const pane = getPane(event.currentTarget);
    if (!pane) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    event.currentTarget.classList.add('dragging');
    dragRef.current = { from: getClient(event, axis), at: viewport.getPosition()[axis], range: viewport.getGeometry(pane, axis).range };
  };

  const handleThumbMove = (event: PointerEvent<HTMLSpanElement>): void => {
    const drag = dragRef.current;
    const bar = event.currentTarget.parentElement;
    if (!drag || !bar) return;
    const track = axis === 'x' ? bar.clientWidth : bar.clientHeight;
    const length = parseFloat(axis === 'x' ? event.currentTarget.style.width : event.currentTarget.style.height) || 0;
    const moved = ((getClient(event, axis) - drag.from) / Math.max(track - length, 1)) * drag.range;
    moveAlong(drag.at - moved - viewport.getPosition()[axis]);
  };

  const handleThumbEnd = (event: PointerEvent<HTMLSpanElement>): void => {
    dragRef.current = null;
    event.currentTarget.classList.remove('dragging');
  };

  // NOTE: a press on the track moves a page toward it.
  const handleTrackDown = (event: PointerEvent<HTMLDivElement>): void => {
    const thumb = event.currentTarget.firstElementChild;
    const pane = getPane(event.currentTarget);
    if (event.target !== event.currentTarget || !thumb || !pane) return;
    const box = thumb.getBoundingClientRect();
    const isBefore = axis === 'x' ? event.clientX < box.left : event.clientY < box.top;
    moveAlong((isBefore ? 1 : -1) * viewport.getGeometry(pane, axis).room * 0.9);
  };

  return (
    <div className={`scrollbar ${axis}`} aria-hidden="true" hidden onPointerDown={handleTrackDown}>
      <span
        className="thumb"
        onPointerDown={handleThumbDown}
        onPointerMove={handleThumbMove}
        onPointerUp={handleThumbEnd}
        onPointerCancel={handleThumbEnd}
      />
    </div>
  );
};
