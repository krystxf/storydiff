// What the in-app probe (probe.ts) reads below an element: its text, the name assistive technology
// makes of that, and the size and colors of nested text.

import { asFiber, HOST_COMPONENT, HOST_TEXT, propsOf, type Fiber, type Fields } from './probe-fiber.ts';
import { flatten, isHiddenFromA11y, isLabelNeutral, labelOf } from './probe-props.ts';

/** All strings rendered below a fiber (its HostText descendants), in order. */
export function textBelow(fiber: unknown, out: string[] = []): string[] {
  for (let f = asFiber(fiber); f; f = asFiber(f.sibling)) {
    if (f.tag === HOST_TEXT && typeof f.memoizedProps === 'string') out.push(f.memoizedProps);
    else if (!(f.tag === HOST_COMPONENT && isHiddenFromA11y(propsOf(f)))) textBelow(f.child, out);
  }
  return out;
}

/**
 * The name VoiceOver reads for an accessible element: its own label, else (what React Native's iOS
 * view does) the labels and text of the views inside it. Also the native components inside it that
 * might add a label JS does not know about.
 */
export function accessibleName(fiber: Fiber): { name: string; nativeChildren?: string[] } {
  const own = labelOf(propsOf(fiber));
  if (own !== undefined) return { name: own.trim() };
  const parts: string[] = [];
  const natives = new Set<string>();
  const walk = (first: unknown) => {
    for (let f = asFiber(first); f; f = asFiber(f.sibling)) {
      if (f.tag === HOST_TEXT && typeof f.memoizedProps === 'string') parts.push(f.memoizedProps);
      else if (f.tag === HOST_COMPONENT && isHiddenFromA11y(propsOf(f))) continue;
      else {
        const label = f.tag === HOST_COMPONENT ? labelOf(propsOf(f)) : undefined;
        if (label) {
          parts.push(label);
          continue;
        }
        if (f.tag === HOST_COMPONENT && !isLabelNeutral(String(f.type))) natives.add(String(f.type));
        walk(f.child);
      }
    }
  };
  walk(fiber.child);
  const name = parts.join(' ').replace(/\s+/g, ' ').trim();
  return natives.size ? { name, nativeChildren: [...natives] } : { name };
}

/** React Native's text size when no style sets one (TextAttributes::defaultTextAttributes). */
const DEFAULT_FONT_SIZE = 14;

/**
 * The size a top-level Text is checked at: its own, else React Native's default (a Text does not
 * inherit from a View), or a nested span's when that is smaller (spans inherit the parent's size
 * unless they set one), since the smallest text sets the contrast threshold.
 */
export function fontSizeOf(style: Fields, children: unknown): number {
  let size = typeof style.fontSize === 'number' ? style.fontSize : DEFAULT_FONT_SIZE;
  const walk = (fiber: unknown) => {
    for (let f = asFiber(fiber); f; f = asFiber(f.sibling)) {
      if (f.tag !== HOST_COMPONENT) {
        walk(f.child);
        continue;
      }
      const nested = flatten(propsOf(f).style).fontSize;
      if (typeof nested === 'number' && textBelow(f.child).join('').trim()) size = Math.min(size, nested);
      walk(f.child);
    }
  };
  walk(children);
  return size;
}

export function hasNestedColor(fiber: unknown): boolean {
  for (let f = asFiber(fiber); f; f = asFiber(f.sibling)) {
    if (f.tag === HOST_COMPONENT && flatten(propsOf(f).style).color != null) return true;
    if (hasNestedColor(f.child)) return true;
  }
  return false;
}
