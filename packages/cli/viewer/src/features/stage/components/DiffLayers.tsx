// Over the new version, in the pane that shows it: the changed pixels in one vivid color (and, for
// Flash, the same in a second color that takes turns with it), and Focus, which dims all but the
// changed areas. All are canvases painted from the diff image (../utils/mask.ts).

import { useEffect, useLayoutEffect, useRef } from 'react';

import { getScale, type Item } from '../../../lib/model.ts';
import { getModel } from '../../../stores/viewer.ts';
import { viewport } from '../../../stores/viewport.ts';
import { getMask, paintFocus, paintHighlight } from '../utils/mask.ts';

type HighlightProps = { item: Item; color: 'highlight' | 'flash' };

const Highlight = ({ item, color }: HighlightProps) => {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const shot = item.images?.diff;
  const scale = getScale(getModel(), item);

  useEffect(() => {
    let isCurrent = true;
    const paint = async (): Promise<void> => {
      const mask = await getMask(item);
      const canvas = canvasRef.current;
      if (!mask || !canvas || !isCurrent) return;
      paintHighlight(canvas, { mask, color });
      canvas.setAttribute('data-ready', '');
    };
    void paint();
    return () => {
      isCurrent = false;
    };
  }, [item, color]);

  if (!shot) return null;
  return (
    <canvas
      ref={canvasRef}
      className={color === 'flash' ? 'layer-alt' : 'layer-diff'}
      aria-hidden="true"
      width={shot.w}
      height={shot.h}
      style={{ width: `${shot.w / scale}px`, height: `${shot.h / scale}px` }}
    />
  );
};

type FocusProps = { item: Item };

const FocusDim = ({ item }: FocusProps) => {
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    let isCurrent = true;
    const paint = async (): Promise<void> => {
      const mask = await getMask(item);
      const canvas = canvasRef.current;
      if (!mask || !canvas || !isCurrent) return;
      const hasChanges = paintFocus(canvas, { mask, canvasSize: viewport.getCanvas(), scale: getScale(getModel(), item) });
      if (hasChanges) canvas.setAttribute('data-ready', '');
    };
    void paint();
    // NOTE: the dim grid covers the whole canvas, so it is painted again when the canvas grows.
    const stopListening = viewport.onCanvasResize(() => void paint());
    return () => {
      isCurrent = false;
      stopListening();
    };
  }, [item]);

  return <canvas ref={canvasRef} className="layer-focus" aria-hidden="true" />;
};

type Props = { item: Item; isDiffOn: boolean; isFocusOn: boolean; isFlashOn: boolean };

export const DiffLayers = ({ item, isDiffOn, isFocusOn, isFlashOn }: Props) => {
  // NOTE: the swipe clips the layers from the divider on; a layer that just came needs its clip.
  useLayoutEffect(() => viewport.refresh(), [isDiffOn, isFocusOn, isFlashOn]);
  return (
    <>
      {isDiffOn ? <Highlight item={item} color="highlight" /> : null}
      {isDiffOn && isFlashOn ? <Highlight item={item} color="flash" /> : null}
      {isFocusOn ? <FocusDim item={item} /> : null}
    </>
  );
};
