// The touch target checks of the React Native accessibility checks (check.ts): WCAG 2.5.8 and the
// platform's own minimum.

import { node, round } from './a11y-node.ts';
import type { Collector } from './rules.ts';
import type { CheckOptions, NativeFrame, NativeInputElement, NativeTouchableElement } from './types.ts';

/** What is touched: a touchable, or a text input (touching it focuses it). */
export type Target = NativeTouchableElement | NativeInputElement;

/** The touch area: the frame grown by hitSlop. */
function touchArea(e: Target): NativeFrame {
  const s = e.hitSlop ?? {};
  return {
    x: e.frame.x - (s.left ?? 0),
    y: e.frame.y - (s.top ?? 0),
    width: e.frame.width + (s.left ?? 0) + (s.right ?? 0),
    height: e.frame.height + (s.top ?? 0) + (s.bottom ?? 0),
  };
}

function circleHitsRect(cx: number, cy: number, radius: number, r: NativeFrame): boolean {
  const nx = Math.max(r.x, Math.min(cx, r.x + r.width));
  const ny = Math.max(r.y, Math.min(cy, r.y + r.height));
  return round(Math.hypot(cx - nx, cy - ny)) < radius;
}

export function checkTargets(targets: Target[], o: CheckOptions, platform: 'ios' | 'android', out: Collector) {
  const areas = targets.map(touchArea);
  // Rounded before it is compared, like the distances: Android measures in 32-bit floats, where 48 dp can be 47.99997.
  const isUnder = (a: NativeFrame, min: number) => round(a.width) < min || round(a.height) < min;
  const hig = platform === 'android' ? 48 : 44;
  const unit = platform === 'android' ? 'dp' : 'pt';
  targets.forEach((e, i) => {
    const a = touchArea(e);
    const size = `${round(a.width)}×${round(a.height)} ${unit}${e.hitSlop ? ' with hitSlop' : ''}`;
    if (isUnder(a, 24)) {
      // WCAG 2.5.8 spacing exception: a 24-diameter circle on the target's center must not
      // intersect another target, nor the circle of another undersized target.
      const cx = a.x + a.width / 2;
      const cy = a.y + a.height / 2;
      const isCrowded = areas.some((b, j) => {
        if (j === i) return false;
        if (circleHitsRect(cx, cy, 12, b)) return true;
        return isUnder(b, 24) && round(Math.hypot(cx - (b.x + b.width / 2), cy - (b.y + b.height / 2))) < 24;
      });
      if (isCrowded) {
        out.add('violations', 'native-target-size', node(e, o, `Touch area ${size}: under 24×24 and too close to another target.`));
        return;
      }
      out.add(
        'violations',
        'native-target-size-hig',
        node(
          e,
          o,
          `Touch area ${size}: under 24×24 but far enough from other targets for WCAG 2.5.8; under the ${hig}×${hig} ${unit} platform minimum.`,
        ),
      );
      return;
    }
    if (isUnder(a, hig)) {
      out.add(
        'violations',
        'native-target-size-hig',
        node(e, o, `Touch area ${size}, under the ${hig}×${hig} ${unit} platform minimum. Grow it or add hitSlop.`),
      );
    }
  });
}
