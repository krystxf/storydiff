import { useSyncExternalStore } from 'react';
import { MinusIcon, PlusIcon } from '../../../components/Icons.tsx';
import { Tip } from '../../../components/Tip.tsx';
import { viewport } from '../../../stores/viewport.ts';

const handleZoomOut = (): void => viewport.stepZoom(-1);
const handleZoomIn = (): void => viewport.stepZoom(1);

/** Zoom out, the zoom (a click goes to actual size), zoom in. */
export const ZoomControls = () => {
  const zoom = useSyncExternalStore(viewport.subscribe, viewport.getSnapshot);
  return (
    <div className="zoom" role="group" aria-label="Zoom">
      <Tip tip="Zoom out" shortcut="zoomOut">
        <button
          type="button"
          className="icon-button"
          id="zoom-out"
          aria-label="Zoom out"
          disabled={!zoom.canZoomOut}
          onClick={handleZoomOut}
        >
          <MinusIcon />
        </button>
      </Tip>
      <Tip tip="Actual size" shortcut="actualSize">
        <button
          type="button"
          className="zoom-value"
          id="zoom-value"
          aria-label={`Zoom ${zoom.label}. Actual size`}
          onClick={viewport.showActualSize}
        >
          {zoom.label}
        </button>
      </Tip>
      <Tip tip="Zoom in" shortcut="zoomIn">
        <button type="button" className="icon-button" id="zoom-in" aria-label="Zoom in" disabled={!zoom.canZoomIn} onClick={handleZoomIn}>
          <PlusIcon />
        </button>
      </Tip>
    </div>
  );
};
