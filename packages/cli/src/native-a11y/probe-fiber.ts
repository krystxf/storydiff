// The parts of the in-app probe (probe.ts) that lean on the internals of React and React Native: the
// fibers of the mounted tree, and where on the screen the view of one is. They rely on:
//   - React's fiber internals: a class instance's `_reactInternals` (React >= 17), fiber
//     `tag`/`type`/`memoizedProps`/`stateNode`/`child`/`sibling`/`return`/`alternate`. The same fields
//     React DevTools reads; stable since React 16, but not a public API.
//   - Measuring a host component: Fabric's global `nativeFabricUIManager.measureInWindow(node)` on
//     `stateNode.node`, else the Paper host instance's own `measureInWindow`.

import type { NativeFrame } from './types.ts';

/** The fields of a fiber the probe reads. What React and the app put in them is checked where it is used. */
export type Fiber = {
  tag: number;
  type: unknown;
  memoizedProps: unknown;
  stateNode: unknown;
  child: unknown;
  sibling: unknown;
  return: unknown;
};
export type Fields = Record<string, unknown>;

export const isObject = (value: unknown): value is Fields => typeof value === 'object' && value !== null;
/** A field of a value that may be anything. */
export const read = (value: unknown, field: string): unknown => (isObject(value) ? value[field] : undefined);
const isFiber = (value: unknown): value is Fiber => typeof read(value, 'tag') === 'number';
export const asFiber = (value: unknown): Fiber | null => (isFiber(value) ? value : null);
export const propsOf = (fiber: Fiber): Fields => (isObject(fiber.memoizedProps) ? fiber.memoizedProps : {});
export const textOf = (value: unknown): string | undefined => (typeof value === 'string' ? value : undefined);
export const numberOf = (value: unknown): number | undefined => (typeof value === 'number' ? value : undefined);

const HOST_ROOT = 3;
export const HOST_COMPONENT = 5;
export const HOST_TEXT = 6;

type Measurer = { measureInWindow(...args: unknown[]): void };
const isMeasurer = (value: unknown): value is Measurer => typeof read(value, 'measureInWindow') === 'function';

export function measure(fiber: Fiber): Promise<NativeFrame | null> {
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
export function currentFiberOf(instance: unknown): Fiber | null {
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

/** The native view that a component is in. */
export function hostAbove(fiber: Fiber | null): Fiber | null {
  let up = asFiber(fiber?.return);
  while (up && up.tag !== HOST_COMPONENT) up = asFiber(up.return);
  return up;
}

/** The native views right below a fiber, with no other one in between. */
function hostsBelow(fiber: Fiber): Fiber[] {
  const found: Fiber[] = [];
  for (let f = asFiber(fiber.child); f; f = asFiber(f.sibling)) found.push(...(f.tag === HOST_COMPONENT ? [f] : hostsBelow(f)));
  return found;
}

/** The tallest of the vertical scroll views below a fiber: its height, and that of what it scrolls. */
export async function measureScroll(fiber: Fiber): Promise<{ height: number; content: number } | undefined> {
  const views = hostsBelow(fiber);
  const found: { height: number; content: number }[] = [];
  for (let view = views.shift(); view; view = views.shift()) {
    const inside = hostsBelow(view);
    views.push(...inside);
    // A Modal is a window of its own: it would stay where it is while the story behind it moves.
    if (String(view.type).endsWith('ModalHostView')) return undefined;
    if (view.type !== 'RCTScrollView' || propsOf(view).horizontal === true) continue;
    // On iOS a RefreshControl is in there too.
    const [own, ...contents] = await Promise.all([view, ...inside].map(measure));
    if (own) found.push({ height: own.height, content: Math.max(0, ...contents.map((frame) => frame?.height ?? 0)) });
  }
  return found.sort((a, b) => b.height - a.height)[0];
}

type Settable = { setNativeProps(...args: unknown[]): void };
const isSettable = (value: unknown): value is Settable => typeof read(value, 'setNativeProps') === 'function';

/** Set styles of a native view past React, which keeps them until the view is unmounted. Nothing happens where that is not possible. */
export function setStyle(fiber: Fiber, style: Fields): void {
  const fabric = read(globalThis, 'nativeFabricUIManager');
  const node = read(fiber.stateNode, 'node');
  if (node && isSettable(fabric)) fabric.setNativeProps(node, style);
  else if (isSettable(fiber.stateNode)) fiber.stateNode.setNativeProps({ style });
}

/** The app's outermost native view, which fills the window: its size gives the screenshot's scale. */
export function rootHostOf(fiber: Fiber | null): Fiber | null {
  if (!fiber) return null;
  let root: Fiber = fiber;
  for (let up = asFiber(root.return); up; up = asFiber(up.return)) root = up;
  const current = read(root.stateNode, 'current');
  for (let f: Fiber | null = isFiber(current) ? current : root; f; f = asFiber(f.child)) {
    if (f.tag === HOST_COMPONENT) return f;
  }
  return null;
}
