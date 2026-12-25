// What the in-app probe (probe.ts) reads below an element: its text, the name assistive technology
// makes of that, and the size and colors of nested text.

import { asFiber, HOST_COMPONENT, HOST_TEXT, numberOf, propsOf, textOf, type Fiber, type Fields } from './probe-fiber.ts';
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

type Font = { fontSize: number; fontWeight?: string };

/** The font of a Text with this style, which takes from the Text around it what it does not set itself. */
const fontOf = (style: Fields, around: Font): Font => ({
  fontSize: numberOf(style.fontSize) ?? around.fontSize,
  fontWeight: textOf(style.fontWeight) ?? numberOf(style.fontWeight)?.toString() ?? around.fontWeight,
});

/** WCAG counts bold text as large from 18.66 on, other text from 24 on (isLargeText): the size at which it would count the same if it was not bold. */
const plainSize = ({ fontSize, fontWeight = '' }: Font): number =>
  fontWeight === 'bold' || Number(fontWeight) >= 700 ? (fontSize * 24) / 18.66 : fontSize;

/**
 * The font a top-level Text is checked at: of the strings in it, that of the one which is the least
 * large text. A Text does not inherit from a View, so without a size of its own it has React Native's
 * default.
 */
export function strictestFont(style: Fields, children: unknown): Font {
  const own = fontOf(style, { fontSize: DEFAULT_FONT_SIZE });
  const fonts: Font[] = [];
  const walk = (first: unknown, font: Font) => {
    for (let f = asFiber(first); f; f = asFiber(f.sibling)) {
      if (f.tag === HOST_TEXT && typeof f.memoizedProps === 'string' && f.memoizedProps.trim()) fonts.push(font);
      walk(f.child, f.tag === HOST_COMPONENT ? fontOf(flatten(propsOf(f).style), font) : font);
    }
  };
  walk(children, own);
  return fonts.sort((a, b) => plainSize(a) - plainSize(b))[0] ?? own;
}

export function hasNestedColor(fiber: unknown): boolean {
  for (let f = asFiber(fiber); f; f = asFiber(f.sibling)) {
    if (f.tag === HOST_COMPONENT && flatten(propsOf(f).style).color != null) return true;
    if (hasNestedColor(f.child)) return true;
  }
  return false;
}
