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

import type { NativeElement, NativeTree, NativeFrame } from './types.ts';

export const REQUEST_EVENT = 'storydiff/a11y-request';
export const RESULT_EVENT = 'storydiff/a11y-result';

/** The bits of React the probe needs (passed in so this file has no imports). */
export type ReactLike = {
  Component: new (props: any) => any;
  createElement: (type: any, props?: any, ...children: any[]) => any;
};

/** A Storybook channel: `addons.getChannel()`. */
export type ChannelLike = {
  on(event: string, listener: (...args: any[]) => void): void;
  emit(event: string, ...args: any[]): void;
};

type Fiber = {
  tag: number;
  type: unknown;
  memoizedProps: any;
  stateNode: any;
  child: Fiber | null;
  sibling: Fiber | null;
  return: Fiber | null;
  alternate: Fiber | null;
};

const HOST_ROOT = 3;
const HOST_COMPONENT = 5;
const HOST_TEXT = 6;

const TEXT_TYPES = new Set(['RCTText', 'AndroidTextView']);
const VIRTUAL_TEXT_TYPES = new Set(['RCTVirtualText']);
const MAX_ELEMENTS = 2000;
const IMAGE_TYPE = /(^RCTImageView$|Image)/; // RN Image, Expo Image (ViewManagerAdapter_ExpoImage), ...

type Style = Record<string, any>;

function flatten(style: any, out: Style = {}): Style {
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

function isHiddenFromA11y(p: any): boolean {
  return p?.accessibilityElementsHidden === true || p?.['aria-hidden'] === true || p?.importantForAccessibility === 'no-hide-descendants';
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

function isTouchable(type: string, p: any): boolean {
  if (SCROLL_TYPES.test(type) || INPUT_TYPES.test(type)) return false;
  // Pressability (Pressable, Touchable*, Text onPress) gives its host view onClick and the responder
  // handlers; Storybook's own wrapper only has onStartShouldSetResponder, so it does not count.
  return typeof p?.onClick === 'function' || typeof p?.onResponderRelease === 'function' || typeof p?.onPress === 'function';
}

function labelOf(p: any): string | undefined {
  const l = p?.accessibilityLabel ?? p?.['aria-label'];
  return typeof l === 'string' ? l : undefined;
}

/** All strings rendered below a fiber (its HostText descendants), in order. */
function textBelow(fiber: Fiber | null, out: string[] = []): string[] {
  for (let f = fiber; f; f = f.sibling) {
    if (f.tag === HOST_TEXT && typeof f.memoizedProps === 'string') out.push(f.memoizedProps);
    else if (!(f.tag === HOST_COMPONENT && isHiddenFromA11y(f.memoizedProps))) textBelow(f.child, out);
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
  const own = labelOf(fiber.memoizedProps);
  if (own !== undefined) return { name: own.trim() };
  const parts: string[] = [];
  const natives = new Set<string>();
  const walk = (f: Fiber | null) => {
    for (; f; f = f.sibling) {
      if (f.tag === HOST_TEXT && typeof f.memoizedProps === 'string') parts.push(f.memoizedProps);
      else if (f.tag === HOST_COMPONENT && isHiddenFromA11y(f.memoizedProps)) continue;
      else if (f.tag === HOST_COMPONENT && labelOf(f.memoizedProps)) parts.push(labelOf(f.memoizedProps)!);
      else {
        if (f.tag === HOST_COMPONENT && !isLabelNeutral(String(f.type))) natives.add(String(f.type));
        walk(f.child);
      }
    }
  };
  walk(fiber.child);
  const name = parts.join(' ').replace(/\s+/g, ' ').trim();
  return natives.size ? { name, nativeChildren: [...natives] } : { name };
}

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
      const fabric = (globalThis as any).nativeFabricUIManager;
      const node = fiber.stateNode?.node;
      if (fabric && node) fabric.measureInWindow(node, finish);
      else if (typeof fiber.stateNode?.measureInWindow === 'function') fiber.stateNode.measureInWindow(finish);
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
function currentFiberOf(instance: any): Fiber | null {
  const fiber: Fiber | undefined = instance?._reactInternals ?? instance?._reactInternalFiber;
  if (!fiber) return null;
  let root: Fiber = fiber;
  while (root.return) root = root.return;
  const current: Fiber | undefined = root.tag === HOST_ROOT ? root.stateNode?.current : undefined;
  if (!current) return fiber;
  // The instance is shared by a fiber and its alternate; find the one in the committed tree.
  const stack: Fiber[] = [current];
  while (stack.length) {
    const f = stack.pop()!;
    if (f.stateNode === instance) return f;
    if (f.sibling) stack.push(f.sibling);
    if (f.child) stack.push(f.child);
  }
  return fiber;
}

type Unmeasured<T> = T extends unknown ? Omit<T, 'frame'> : never;
type Pending = {
  fiber: Fiber;
  element: Unmeasured<NativeElement>;
};

/** Walk the story's tree and measure the elements the checks need. */
export async function collect(instance: any, storyId: string, platform: string): Promise<NativeTree> {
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
  const visit = (fiber: Fiber | null, ctx: Ctx) => {
    for (let f = fiber; f; f = f.sibling) {
      if (f.tag !== HOST_COMPONENT) {
        visit(f.child, ctx);
        continue;
      }
      const type = String(f.type);
      const props = f.memoizedProps ?? {};
      const style = flatten(props.style);
      if (style.display === 'none') continue;
      const testID = typeof props.testID === 'string' && props.testID ? props.testID : undefined;
      const nativeID = typeof props.nativeID === 'string' && props.nativeID ? props.nativeID : undefined;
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
        disabled: ctx.disabled || props.disabled === true || props.accessibilityState?.disabled === true || props['aria-disabled'] === true,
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
        role: props.accessibilityRole ?? props.role,
        hint: props.accessibilityHint,
        state: props.accessibilityState ?? undefined,
        hitSlop:
          typeof props.hitSlop === 'number'
            ? { top: props.hitSlop, left: props.hitSlop, bottom: props.hitSlop, right: props.hitSlop }
            : (props.hitSlop ?? undefined),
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
            fontWeight: style.fontWeight != null ? String(style.fontWeight) : undefined,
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
  visit(probe?.child ?? null, { path: 'Story', opacity: 1, hidden: false, inText: false, inAccessible: false, disabled: false });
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
  while (root.return) root = root.return;
  for (let f: Fiber | null = root.stateNode?.current ?? root; f; f = f.child) {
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
function fontSizeOf(style: Style, children: Fiber | null): number {
  let size = typeof style.fontSize === 'number' ? style.fontSize : DEFAULT_FONT_SIZE;
  const walk = (fiber: Fiber | null) => {
    for (let f = fiber; f; f = f.sibling) {
      if (f.tag !== HOST_COMPONENT) {
        walk(f.child);
        continue;
      }
      const nested = flatten(f.memoizedProps?.style).fontSize;
      if (typeof nested === 'number' && textBelow(f.child).join('').trim()) size = Math.min(size, nested);
      walk(f.child);
    }
  };
  walk(children);
  return size;
}

function hasNestedColor(fiber: Fiber | null): boolean {
  for (let f = fiber; f; f = f.sibling) {
    if (f.tag === HOST_COMPONENT && flatten(f.memoizedProps?.style).color != null) return true;
    if (hasNestedColor(f.child)) return true;
  }
  return false;
}

/**
 * The decorator. Mount it once in `.rnstorybook/preview.tsx`. It answers REQUEST_EVENT with
 * RESULT_EVENT `{ requestId, storyId, tree | error }` for the story that is on screen.
 */
export function storydiffA11y(opts: { React: ReactLike; getChannel: () => ChannelLike; platform?: string }) {
  const { React } = opts;
  let mounted: { instance: any; storyId: string } | null = null;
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
    const answer = async (req: { requestId?: string } = {}): Promise<void> => {
      const reply = { requestId: req?.requestId, storyId: mounted?.storyId };
      try {
        if (!mounted) throw new Error('no story is mounted');
        const tree = await collect(mounted.instance, mounted.storyId, opts.platform ?? '');
        // Through JSON first: the channel's serializer would send undefined as "_undefined_".
        channel.emit(RESULT_EVENT, { ...reply, tree: JSON.parse(JSON.stringify(tree)) });
      } catch (e) {
        channel.emit(RESULT_EVENT, { ...reply, error: String((e as Error)?.message ?? e) });
      }
    };
    channel.on(REQUEST_EVENT, (req?: { requestId?: string }) => void answer(req));
  };

  class StorydiffA11yProbe extends React.Component {
    // No `declare props`: Metro's Babel preset rejects declare fields.
    componentDidMount() {
      mounted = { instance: this, storyId: (this as any).props.storyId };
    }
    componentDidUpdate() {
      mounted = { instance: this, storyId: (this as any).props.storyId };
    }
    componentWillUnmount() {
      if (mounted?.instance === this) mounted = null;
    }
    render() {
      return (this as any).props.children;
    }
  }

  return (Story: any, context: { id: string }) => {
    listen();
    return React.createElement(StorydiffA11yProbe, { storyId: context.id }, React.createElement(Story));
  };
}
