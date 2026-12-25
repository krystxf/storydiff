// The walk of the in-app probe (probe.ts) through the rendered story: which of its host components the
// checks need, and what each is, all but its frame.

import { asFiber, HOST_COMPONENT, isObject, numberOf, propsOf, read, textOf, type Fiber, type Fields } from './probe-fiber.ts';
import {
  colorValue,
  flatten,
  hitSlopOf,
  IMAGE_TYPE,
  INPUT_TYPES,
  isHiddenFromA11y,
  isTouchable,
  isTransparent,
  labelOf,
  TEXT_TYPES,
  VIRTUAL_TEXT_TYPES,
} from './probe-props.ts';
import { accessibleName, fontSizeOf, hasNestedColor, textBelow } from './probe-text.ts';
import type { ElementBase, NativeElement } from './types.ts';

const MAX_ELEMENTS = 2000;

type Unmeasured<T> = T extends unknown ? Omit<T, 'frame'> : never;
type Pending = {
  fiber: Fiber;
  element: Unmeasured<NativeElement>;
};

/** What an element takes from those around it. */
type Ctx = {
  path: string;
  opacity: number;
  background?: string;
  hidden: boolean;
  inText: boolean;
  /** Below an accessible element: iOS does not focus it on its own. */
  inAccessible: boolean;
  disabled: boolean;
};

/** What every element says of its host component, and the context for those inside it. */
function place(type: string, props: Fields, style: Fields, ctx: Ctx, id: string): { base: Unmeasured<ElementBase>; next: Ctx } {
  const testID = textOf(props.testID) || undefined;
  const nativeID = textOf(props.nativeID) || undefined;
  const path = `${ctx.path} > ${type}${testID || nativeID ? `#${testID ?? nativeID}` : ''}`;
  const opacity = ctx.opacity * (typeof style.opacity === 'number' ? style.opacity : 1);
  const bg = colorValue(style.backgroundColor);
  const next: Ctx = {
    path,
    opacity,
    // A color that cannot be read (PlatformColor) still covers those behind it: unknown, not theirs.
    background: isTransparent(bg) && (bg || !style.backgroundColor) ? ctx.background : bg,
    hidden: ctx.hidden || isHiddenFromA11y(props),
    inText: ctx.inText || TEXT_TYPES.has(type),
    inAccessible: ctx.inAccessible || props.accessible === true,
    disabled:
      ctx.disabled || props.disabled === true || read(props.accessibilityState, 'disabled') === true || props['aria-disabled'] === true,
  };
  const base = {
    id,
    hostType: type,
    path,
    hidden: next.hidden || undefined,
    insideAccessible: ctx.inAccessible || undefined,
    disabled: next.disabled || undefined,
    opacity: opacity !== 1 ? opacity : undefined,
    testID,
    nativeID,
  };
  return { base, next };
}

function textElement(f: Fiber, style: Fields, base: Unmeasured<ElementBase>, background: string | undefined): Unmeasured<NativeElement> {
  return {
    ...base,
    kind: 'text',
    text: textBelow(f.child).join(''),
    color: colorValue(style.color),
    fontSize: fontSizeOf(style, f.child),
    fontWeight: textOf(style.fontWeight) ?? numberOf(style.fontWeight)?.toString(),
    backgroundColor: background, // its own, else the nearest ancestor's
    mixedColors: hasNestedColor(f.child) || undefined,
  };
}

/** The input, the touchable or the image that a host component is, if any. */
function controlElement(f: Fiber, type: string, props: Fields, base: Unmeasured<ElementBase>): Unmeasured<NativeElement> | null {
  const a11y = {
    accessible: typeof props.accessible === 'boolean' ? props.accessible : undefined,
    label: labelOf(props),
    role: textOf(props.accessibilityRole ?? props.role),
    hint: textOf(props.accessibilityHint),
    state: isObject(props.accessibilityState) ? props.accessibilityState : undefined,
    hitSlop: hitSlopOf(props.hitSlop),
  };
  if (INPUT_TYPES.test(type)) {
    const by = props.accessibilityLabelledBy ?? props['aria-labelledby'];
    return {
      ...base,
      ...a11y,
      kind: 'input',
      name: (a11y.label ?? '').trim(),
      placeholder: typeof props.placeholder === 'string' && props.placeholder.trim() ? props.placeholder : undefined,
      labelledBy: typeof by === 'string' ? [by] : Array.isArray(by) ? by.filter((x: unknown) => typeof x === 'string') : undefined,
    };
  }
  if (isTouchable(type, props) && props.accessible !== false && !VIRTUAL_TEXT_TYPES.has(type)) {
    return { ...base, ...a11y, kind: 'touchable', ...accessibleName(f) };
  }
  if (IMAGE_TYPE.test(type)) return { ...base, ...a11y, kind: 'image', ...accessibleName(f) };
  return null;
}

/** The elements of a story the checks need, each with the fiber to measure. */
export function elementsOf(story: unknown): Pending[] {
  const pending: Pending[] = [];
  let seq = 0;
  const visit = (fiber: unknown, ctx: Ctx) => {
    for (let f = asFiber(fiber); f; f = asFiber(f.sibling)) {
      if (f.tag !== HOST_COMPONENT) {
        visit(f.child, ctx);
        continue;
      }
      const type = String(f.type);
      const props = propsOf(f);
      const style = flatten(props.style);
      if (style.display === 'none') continue;
      const { base, next } = place(type, props, style, ctx, `e${seq++}`);
      if (TEXT_TYPES.has(type) && !ctx.inText) pending.push({ fiber: f, element: textElement(f, style, base, next.background) });
      const control = controlElement(f, type, props, base);
      if (control) pending.push({ fiber: f, element: control });
      visit(f.child, next);
    }
  };
  visit(story, { path: 'Story', opacity: 1, hidden: false, inText: false, inAccessible: false, disabled: false });
  pending.splice(MAX_ELEMENTS);
  return pending;
}
