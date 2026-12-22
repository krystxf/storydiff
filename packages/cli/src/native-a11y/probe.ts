// The in-app half of the React Native accessibility checks, published as
// `storydiff-cli/react-native`: a Storybook decorator that, when storydiff asks over the Storybook
// channel, walks the rendered story's React tree and sends back what each text, touchable and image
// element really is (frame, text, declared colors and font, accessibility props). It runs in the
// app's JS bundle, so it imports nothing: React and the channel are passed in, and this file
// type-checks without react or react-native types.
//
//   // .rnstorybook/preview.tsx
//   import React from 'react';
//   import { addons } from 'storybook/preview-api';
//   import { storydiffA11y } from 'storydiff-cli/react-native';
//   const preview = { decorators: [storydiffA11y({ React, getChannel: () => addons.getChannel() })] };
//
// What it relies on (see README.md):
//   - React's fiber internals: a class instance's `_reactInternals` (React >= 17), fiber
//     `tag`/`type`/`memoizedProps`/`stateNode`/`child`/`sibling`/`return`/`alternate`. The same fields
//     React DevTools reads; stable since React 16, but not a public API.
//   - Measuring a host component: Fabric's global `nativeFabricUIManager.measureInWindow(node)` on
//     `stateNode.node`, else the Paper host instance's own `measureInWindow`.
//   - Host component names: RCTText/RCTVirtualText (text), RCTImageView and Expo Image (images).

import type { NativeElement, NativeFrame, NativeTouchableElement, NativeTree } from './types.ts';

export const REQUEST_EVENT = 'storydiff/a11y-request';
export const RESULT_EVENT = 'storydiff/a11y-result';

/** The bits of React the probe needs (passed in so this file has no imports). `Rendered` is what createElement makes. */
export type ReactLike<Rendered = unknown> = {
  Component: new <Props>(props: Props) => { readonly props: Readonly<Props> };
  // NOTE: a method, not a property: only then may React's own, which takes fewer types than `unknown`, stand for it.
  createElement(type: unknown, props?: object | null, ...children: unknown[]): Rendered;
};

/** A Storybook channel: `addons.getChannel()`. */
export type ChannelLike = {
  on(event: string, listener: (request?: unknown) => void): void;
  emit(event: string, answer: unknown): void;
};

/** The fields of a fiber the probe reads. What React and the app put in them is checked where it is used. */
type Fiber = {
  tag: number;
  type: unknown;
  memoizedProps: unknown;
  stateNode: unknown;
  child: unknown;
  sibling: unknown;
  return: unknown;
};
type Fields = Record<string, unknown>;

const isObject = (value: unknown): value is Fields => typeof value === 'object' && value !== null;
/** A field of a value that may be anything. */
const read = (value: unknown, field: string): unknown => (isObject(value) ? value[field] : undefined);
const isFiber = (value: unknown): value is Fiber => typeof read(value, 'tag') === 'number';
const asFiber = (value: unknown): Fiber | null => (isFiber(value) ? value : null);
const propsOf = (fiber: Fiber): Fields => (isObject(fiber.memoizedProps) ? fiber.memoizedProps : {});
const textOf = (value: unknown): string | undefined => (typeof value === 'string' ? value : undefined);
const numberOf = (value: unknown): number | undefined => (typeof value === 'number' ? value : undefined);

const HOST_ROOT = 3;
const HOST_COMPONENT = 5;
const HOST_TEXT = 6;

const TEXT_TYPES = new Set(['RCTText', 'AndroidTextView']);
const VIRTUAL_TEXT_TYPES = new Set(['RCTVirtualText']);
const MAX_ELEMENTS = 2000;
const IMAGE_TYPE = /(^RCTImageView$|Image)/; // RN Image, Expo Image (ViewManagerAdapter_ExpoImage), ...

function flatten(style: unknown, out: Fields = {}): Fields {
  if (!style) return out;
  if (Array.isArray(style)) {
    for (const s of style) flatten(s, out);
    return out;
  }
  if (typeof style === 'object') Object.assign(out, style);
  return out;
}

/** A color prop as something serializable: strings stay, PlatformColor/DynamicColorIOS do not resolve. */
function colorValue(c: unknown): string | undefined {
  if (typeof c === 'string') return c;
  if (typeof c === 'number') return `#${(c >>> 0).toString(16).padStart(8, '0').slice(2)}${(c >>> 24).toString(16).padStart(2, '0')}`; // processed AARRGGBB -> #RRGGBBAA
  return undefined; // PlatformColor, DynamicColorIOS: not resolvable in JS
}

function isTransparent(c: string | undefined): boolean {
  if (!c) return true;
  const s = c.replace(/\s+/g, '').toLowerCase();
  return s === 'transparent' || /^rgba\(.*,0(\.0+)?\)$/.test(s) || /^#[0-9a-f]{6}00$/.test(s) || /^#[0-9a-f]{3}0$/.test(s);
}

function isHiddenFromA11y(p: Fields): boolean {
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
const INPUT_TYPES = /^(RCTSinglelineTextInputView|RCTMultilineTextInputView|AndroidTextInput)$/;

function isTouchable(type: string, p: Fields): boolean {
  if (SCROLL_TYPES.test(type) || INPUT_TYPES.test(type)) return false;
  // Pressability (Pressable, Touchable*, Text onPress) gives its host view onClick and the responder
  // handlers; Storybook's own wrapper only has onStartShouldSetResponder, so it does not count.
  return typeof p.onClick === 'function' || typeof p.onResponderRelease === 'function' || typeof p.onPress === 'function';
}

const labelOf = (p: Fields): string | undefined => textOf(p.accessibilityLabel ?? p['aria-label']);

/** `hitSlop`: one number for every side, or a number for some. */
function hitSlopOf(value: unknown): NativeTouchableElement['hitSlop'] {
  if (typeof value === 'number') return { top: value, left: value, bottom: value, right: value };
  if (!isObject(value)) return undefined;
  return { top: numberOf(value.top), left: numberOf(value.left), bottom: numberOf(value.bottom), right: numberOf(value.right) };
}

/** All strings rendered below a fiber (its HostText descendants), in order. */
function textBelow(fiber: unknown, out: string[] = []): string[] {
  for (let f = asFiber(fiber); f; f = asFiber(f.sibling)) {
    if (f.tag === HOST_TEXT && typeof f.memoizedProps === 'string') out.push(f.memoizedProps);
    else if (!(f.tag === HOST_COMPONENT && isHiddenFromA11y(propsOf(f)))) textBelow(f.child, out);
  }
  return out;
}

/**
 * Host components that never contribute an accessibility label of their own: React Native's core
 * views, which take it only from props. Any other host component (an SF Symbol, an SVG, a vector
 * icon font view, a third-party native view) may carry a label set natively that JS cannot see.
 */
const LABEL_NEUTRAL = /^(RCTView|RCTText|RCTVirtualText|RCTImageView|RCTSafeAreaView|RNCSafeAreaView|AndroidTextView)$/;
const isLabelNeutral = (type: string): boolean => LABEL_NEUTRAL.test(type) || SCROLL_TYPES.test(type);

/**
 * The name VoiceOver reads for an accessible element: its own label, else (what React Native's iOS
 * view does) the labels and text of the views inside it. Also the native components inside it that
 * might add a label JS does not know about.
 */
function accessibleName(fiber: Fiber): { name: string; nativeChildren?: string[] } {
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

type Measurer = { measureInWindow(...args: unknown[]): void };
const isMeasurer = (value: unknown): value is Measurer => typeof read(value, 'measureInWindow') === 'function';

function measure(fiber: Fiber): Promise<NativeFrame | null> {
  return new Promise((resolve) => {
    const done = (x: number, y: number, width: number, height: number) =>
      resolve(Number.isFinite(x) && Number.isFinite(width) ? { x, y, width, height } : null);
    const timer = setTimeout(() => resolve(null), 1000);
    const finish = (x: number, y: number, w: number, h: number) => {
      clearTimeout(timer);
      done(x, y, w, h);
    };
    try {
      const fabric = read(globalThis, 'nativeFabricUIManager');
      const node = read(fiber.stateNode, 'node');
      if (node && isMeasurer(fabric)) fabric.measureInWindow(node, finish);
      else if (isMeasurer(fiber.stateNode)) fiber.stateNode.measureInWindow(finish);
      else {
        clearTimeout(timer);
        resolve(null);
      }
    } catch {
      clearTimeout(timer);
      resolve(null);
    }
  });
}

/** The committed (current) fiber of a mounted class instance. */
function currentFiberOf(instance: unknown): Fiber | null {
  const fiber = read(instance, '_reactInternals') ?? read(instance, '_reactInternalFiber');
  if (!isFiber(fiber)) return null;
  let root = fiber;
  for (let up = asFiber(root.return); up; up = asFiber(up.return)) root = up;
  const current = root.tag === HOST_ROOT ? read(root.stateNode, 'current') : undefined;
  if (!isFiber(current)) return fiber;
  // The instance is shared by a fiber and its alternate; find the one in the committed tree.
  const stack = [current];
  for (let f = stack.pop(); f; f = stack.pop()) {
    if (f.stateNode === instance) return f;
    stack.push(...[f.sibling, f.child].filter(isFiber));
  }
  return fiber;
}

type Unmeasured<T> = T extends unknown ? Omit<T, 'frame'> : never;
type Pending = {
  fiber: Fiber;
  element: Unmeasured<NativeElement>;
};

/** Walk the story's tree and measure the elements the checks need. */
export async function collect(instance: unknown, storyId: string, platform: string): Promise<NativeTree> {
  const probe = currentFiberOf(instance);
  const pending: Pending[] = [];
  let seq = 0;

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
      const testID = textOf(props.testID) || undefined;
      const nativeID = textOf(props.nativeID) || undefined;
      const path = `${ctx.path} > ${type}${testID || nativeID ? `#${testID ?? nativeID}` : ''}`;
      const opacity = ctx.opacity * (typeof style.opacity === 'number' ? style.opacity : 1);
      const bg = colorValue(style.backgroundColor);
      const next: Ctx = {
        path,
        opacity,
        background: !isTransparent(bg) ? bg : ctx.background,
        hidden: ctx.hidden || isHiddenFromA11y(props),
        inText: ctx.inText || TEXT_TYPES.has(type),
        inAccessible: ctx.inAccessible || props.accessible === true,
        disabled:
          ctx.disabled || props.disabled === true || read(props.accessibilityState, 'disabled') === true || props['aria-disabled'] === true,
      };
      const base = {
        id: `e${seq++}`,
        hostType: type,
        path,
        hidden: next.hidden || undefined,
        insideAccessible: ctx.inAccessible || undefined,
        disabled: next.disabled || undefined,
        opacity: opacity !== 1 ? opacity : undefined,
        testID,
        nativeID,
      };
      const a11y = {
        accessible: typeof props.accessible === 'boolean' ? props.accessible : undefined,
        label: labelOf(props),
        role: textOf(props.accessibilityRole ?? props.role),
        hint: textOf(props.accessibilityHint),
        state: isObject(props.accessibilityState) ? props.accessibilityState : undefined,
        hitSlop: hitSlopOf(props.hitSlop),
      };
      if (TEXT_TYPES.has(type) && !ctx.inText) {
        pending.push({
          fiber: f,
          element: {
            ...base,
            kind: 'text',
            text: textBelow(f.child).join(''),
            color: colorValue(style.color),
            fontSize: fontSizeOf(style, f.child),
            fontWeight: textOf(style.fontWeight) ?? numberOf(style.fontWeight)?.toString(),
            backgroundColor: next.background, // its own, else the nearest ancestor's
            mixedColors: hasNestedColor(f.child) || undefined,
          },
        });
      }
      if (INPUT_TYPES.test(type)) {
        const by = props.accessibilityLabelledBy ?? props['aria-labelledby'];
        pending.push({
          fiber: f,
          element: {
            ...base,
            ...a11y,
            kind: 'input',
            name: (a11y.label ?? '').trim(),
            placeholder: typeof props.placeholder === 'string' && props.placeholder.trim() ? props.placeholder : undefined,
            labelledBy: typeof by === 'string' ? [by] : Array.isArray(by) ? by.filter((x: unknown) => typeof x === 'string') : undefined,
          },
        });
      } else if (isTouchable(type, props) && props.accessible !== false && !VIRTUAL_TEXT_TYPES.has(type)) {
        pending.push({ fiber: f, element: { ...base, ...a11y, kind: 'touchable', ...accessibleName(f) } });
      } else if (IMAGE_TYPE.test(type)) {
        pending.push({ fiber: f, element: { ...base, ...a11y, kind: 'image', ...accessibleName(f) } });
      }
      visit(f.child, next);
    }
  };
  visit(probe?.child, { path: 'Story', opacity: 1, hidden: false, inText: false, inAccessible: false, disabled: false });
  pending.splice(MAX_ELEMENTS);

  const appRoot = rootHostOf(probe);
  const [window, ...frames] = await Promise.all([appRoot ? measure(appRoot) : null, ...pending.map((p) => measure(p.fiber))]);
  const elements: NativeElement[] = [];
  pending.forEach((p, i) => {
    const frame = frames[i];
    if (frame) elements.push({ ...p.element, frame });
  });
  return {
    source: 'rn-fiber-probe',
    platform,
    storyId,
    ...(window && { window: { width: window.width, height: window.height } }),
    elements,
  };
}

/** The app's outermost native view, which fills the window: its size gives the screenshot's scale. */
function rootHostOf(fiber: Fiber | null): Fiber | null {
  if (!fiber) return null;
  let root: Fiber = fiber;
  for (let up = asFiber(root.return); up; up = asFiber(up.return)) root = up;
  const current = read(root.stateNode, 'current');
  for (let f: Fiber | null = isFiber(current) ? current : root; f; f = asFiber(f.child)) {
    if (f.tag === HOST_COMPONENT) return f;
  }
  return null;
}

/** React Native's text size when no style sets one (TextAttributes::defaultTextAttributes). */
const DEFAULT_FONT_SIZE = 14;

/**
 * The size a top-level Text is checked at: its own, else React Native's default (a Text does not
 * inherit from a View), or a nested span's when that is smaller (spans inherit the parent's size
 * unless they set one), since the smallest text sets the contrast threshold.
 */
function fontSizeOf(style: Fields, children: unknown): number {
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

function hasNestedColor(fiber: unknown): boolean {
  for (let f = asFiber(fiber); f; f = asFiber(f.sibling)) {
    if (f.tag === HOST_COMPONENT && flatten(propsOf(f).style).color != null) return true;
    if (hasNestedColor(f.child)) return true;
  }
  return false;
}

/**
 * The decorator. Mount it once in `.rnstorybook/preview.tsx`. It answers REQUEST_EVENT with
 * RESULT_EVENT `{ requestId, storyId, tree | error }` for the story that is on screen.
 */
export function storydiffA11y<Rendered>(opts: { React: ReactLike<Rendered>; getChannel: () => ChannelLike; platform?: string }) {
  const { React } = opts;
  let mounted: { instance: unknown; storyId: string } | null = null;
  let isListening = false;

  const listen = () => {
    if (isListening) return;
    let channel: ChannelLike;
    try {
      channel = opts.getChannel();
    } catch {
      return; // the channel is not set up yet; try again on the next render
    }
    isListening = true;
    // Answers one request; it reports any failure on the channel, so the listener ignores the promise.
    const answer = async (req: unknown): Promise<void> => {
      const reply = { requestId: read(req, 'requestId'), storyId: mounted?.storyId };
      try {
        if (!mounted) throw new Error('no story is mounted');
        const tree = await collect(mounted.instance, mounted.storyId, opts.platform ?? '');
        // Through JSON first: the channel's serializer would send undefined as "_undefined_".
        const plain: unknown = JSON.parse(JSON.stringify(tree));
        channel.emit(RESULT_EVENT, { ...reply, tree: plain });
      } catch (e) {
        channel.emit(RESULT_EVENT, { ...reply, error: String(read(e, 'message') ?? e) });
      }
    };
    channel.on(REQUEST_EVENT, (req) => void answer(req));
  };

  class StorydiffA11yProbe extends React.Component<{ storyId: string; children?: unknown }> {
    // No `declare props`: Metro's Babel preset rejects declare fields.
    componentDidMount() {
      mounted = { instance: this, storyId: this.props.storyId };
    }
    componentDidUpdate() {
      mounted = { instance: this, storyId: this.props.storyId };
    }
    componentWillUnmount() {
      if (mounted?.instance === this) mounted = null;
    }
    render() {
      return this.props.children;
    }
  }

  return (Story: unknown, context: { id: string }): Rendered => {
    listen();
    return React.createElement(StorydiffA11yProbe, { storyId: context.id }, React.createElement(Story));
  };
}
