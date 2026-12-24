// What the type and the props of a host component say to the in-app probe (probe.ts): whether it is a
// text, an image, an input or something to touch, its colors, its label and its hitSlop. The types
// are React Native's names of host components: RCTText/RCTVirtualText (text), RCTImageView and Expo
// Image (images).

import { isObject, numberOf, textOf, type Fields } from './probe-fiber.ts';
import type { NativeTouchableElement } from './types.ts';

export const TEXT_TYPES = new Set(['RCTText', 'AndroidTextView']);
export const VIRTUAL_TEXT_TYPES = new Set(['RCTVirtualText']);
export const IMAGE_TYPE = /(^RCTImageView$|Image)/; // RN Image, Expo Image (ViewManagerAdapter_ExpoImage), ...

export function flatten(style: unknown, out: Fields = {}): Fields {
  if (!style) return out;
  if (Array.isArray(style)) {
    for (const s of style) flatten(s, out);
    return out;
  }
  if (typeof style === 'object') Object.assign(out, style);
  return out;
}

/** A color prop as something serializable: strings stay, PlatformColor/DynamicColorIOS do not resolve. */
export function colorValue(c: unknown): string | undefined {
  if (typeof c === 'string') return c;
  if (typeof c === 'number') return `#${(c >>> 0).toString(16).padStart(8, '0').slice(2)}${(c >>> 24).toString(16).padStart(2, '0')}`; // processed AARRGGBB -> #RRGGBBAA
  return undefined; // PlatformColor, DynamicColorIOS: not resolvable in JS
}

export function isTransparent(c: string | undefined): boolean {
  if (!c) return true;
  const s = c.replace(/\s+/g, '').toLowerCase();
  return s === 'transparent' || /^rgba\(.*,0(\.0+)?\)$/.test(s) || /^#[0-9a-f]{6}00$/.test(s) || /^#[0-9a-f]{3}0$/.test(s);
}

export function isHiddenFromA11y(p: Fields): boolean {
  return p.accessibilityElementsHidden === true || p['aria-hidden'] === true || p.importantForAccessibility === 'no-hide-descendants';
}

/**
 * Scroll views and their content views: ScrollView hands its host view the responder handlers
 * (onResponderGrant, onResponderRelease) to track drags, which makes it look pressable. Names from
 * React Native 0.88's view configs, both architectures: RCTScrollView (iOS and Android vertical),
 * AndroidHorizontalScrollView, RCTScrollContentView and AndroidHorizontalScrollContentView;
 * AndroidScrollView is the older Android name.
 */
const SCROLL_TYPES =
  /^(RCTScrollView|RCTScrollContentView|AndroidScrollView|AndroidHorizontalScrollView|AndroidHorizontalScrollContentView)$/;
/** Text input host views (TextInput spreads Pressability's handlers on them, for focus on press). */
export const INPUT_TYPES = /^(RCTSinglelineTextInputView|RCTMultilineTextInputView|AndroidTextInput)$/;

export function isTouchable(type: string, p: Fields): boolean {
  if (SCROLL_TYPES.test(type) || INPUT_TYPES.test(type)) return false;
  // Pressability (Pressable, Touchable*, Text onPress) gives its host view onClick and the responder
  // handlers; Storybook's own wrapper only has onStartShouldSetResponder, so it does not count.
  return typeof p.onClick === 'function' || typeof p.onResponderRelease === 'function' || typeof p.onPress === 'function';
}

export const labelOf = (p: Fields): string | undefined => textOf(p.accessibilityLabel ?? p['aria-label']);

/** `hitSlop`: one number for every side, or a number for some. */
export function hitSlopOf(value: unknown): NativeTouchableElement['hitSlop'] {
  if (typeof value === 'number') return { top: value, left: value, bottom: value, right: value };
  if (!isObject(value)) return undefined;
  return { top: numberOf(value.top), left: numberOf(value.left), bottom: numberOf(value.bottom), right: numberOf(value.right) };
}

/**
 * Host components that never contribute an accessibility label of their own: React Native's core
 * views, which take it only from props. Any other host component (an SF Symbol, an SVG, a vector
 * icon font view, a third-party native view) may carry a label set natively that JS cannot see.
 */
const LABEL_NEUTRAL = /^(RCTView|RCTText|RCTVirtualText|RCTImageView|RCTSafeAreaView|RNCSafeAreaView|AndroidTextView)$/;
export const isLabelNeutral = (type: string): boolean => LABEL_NEUTRAL.test(type) || SCROLL_TYPES.test(type);
