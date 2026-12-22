// The in-app probe (src/native-a11y/probe.ts) on fake React fiber trees: what it collects from a
// rendered story, without React Native. The fibers carry only the fields the probe reads (tag,
// type, memoizedProps, stateNode, child, sibling, return), as React 19 lays them out.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { collect } from '../src/native-a11y/probe.ts';
import type { NativeElement, NativeFrame } from '../src/native-a11y/types.ts';

type Fiber = {
  tag: number;
  type: unknown;
  memoizedProps: unknown;
  stateNode: unknown;
  child: Fiber | null;
  sibling: Fiber | null;
  return: Fiber | null;
  alternate: null;
};

/** A host element (`type` a string) or a composite one (a function), with its children. */
type Node = { type: string | ((props: never) => unknown); props: Record<string, unknown>; children: (Node | string)[] };

const FRAME: NativeFrame = { x: 0, y: 0, width: 100, height: 44 };

/** JSX for the tests: h('RCTView', { testID: 'a' }, h('RCTText', {}, 'Hi')). Pass `frame` in props to place it. */
function h(type: Node['type'], props: Record<string, unknown> | null, ...children: (Node | string)[]): Node {
  return { type, props: props ?? {}, children };
}

function fiberOf(node: Node | string, parent: Fiber): Fiber {
  if (typeof node === 'string') {
    return { tag: 6, type: null, memoizedProps: node, stateNode: {}, child: null, sibling: null, return: parent, alternate: null };
  }
  const { frame, ...props } = node.props as { frame?: NativeFrame };
  const isHost = typeof node.type === 'string';
  const f: Fiber = {
    tag: isHost ? 5 : 0,
    type: node.type,
    memoizedProps: props,
    // A Paper host instance measures itself; React Native passes x, y, width, height.
    stateNode: isHost ? { measureInWindow: (cb: (...xywh: number[]) => void) => cb(...Object.values(frame ?? FRAME)) } : null,
    child: null,
    sibling: null,
    return: parent,
    alternate: null,
  };
  link(f, node.children);
  return f;
}

function link(parent: Fiber, children: (Node | string)[]) {
  let prev: Fiber | null = null;
  for (const c of children) {
    const f = fiberOf(c, parent);
    if (prev) prev.sibling = f;
    else parent.child = f;
    prev = f;
  }
}

/**
 * Mount `story` under the probe as React would: a HostRoot, the app's root view (390×844), the
 * probe's class fiber (its instance's `_reactInternals`), then the story.
 */
function mount(story: Node | Node[]): object {
  const instance: { _reactInternals?: Fiber } = {};
  const root: Fiber = {
    tag: 3,
    type: null,
    memoizedProps: null,
    stateNode: null,
    child: null,
    sibling: null,
    return: null,
    alternate: null,
  };
  root.stateNode = { current: root };
  const app = fiberOf(h('RCTView', { frame: { x: 0, y: 0, width: 390, height: 844 } }), root);
  root.child = app;
  const probe: Fiber = {
    tag: 1,
    type: class Probe {},
    memoizedProps: {},
    stateNode: instance,
    child: null,
    sibling: null,
    return: app,
    alternate: null,
  };
  app.child = probe;
  link(probe, Array.isArray(story) ? story : [story]);
  instance._reactInternals = probe;
  return instance;
}

async function elementsOf(story: Node | Node[], platform = 'ios'): Promise<NativeElement[]> {
  const tree = await collect(mount(story), 'test--story', platform);
  assert.deepEqual(tree.window, { width: 390, height: 844 });
  return tree.elements;
}

const press = () => {};
/** What Pressable puts on its host view (Pressability's handlers). */
const pressable = {
  onClick: press,
  onResponderGrant: press,
  onResponderRelease: press,
  onStartShouldSetResponder: press,
  accessible: true,
};
const Pressable = ({ children }: { children?: unknown }) => children;

describe('native-a11y probe: the fiber walk', () => {
  it('reports top-level text with its declared style, nested spans as part of it', async () => {
    const [t, ...rest] = await elementsOf(
      h(
        'RCTView',
        { style: { backgroundColor: '#fff' } },
        h('RCTText', { style: [{ color: '#333', fontSize: 16 }, { fontWeight: 'bold' }] }, 'Hello ', h('RCTVirtualText', {}, 'world')),
      ),
    );
    assert.equal(rest.length, 0, 'the nested span is not an element of its own');
    assert.equal(t.kind, 'text');
    if (t.kind !== 'text') return;
    assert.deepEqual(
      [t.text, t.color, t.fontSize, t.fontWeight, t.backgroundColor, t.path],
      ['Hello world', '#333', 16, 'bold', '#fff', 'Story > RCTView > RCTText'],
    );
    assert.equal(t.mixedColors, undefined);
  });

  it('notes nested spans with colors of their own, and multiplies opacity down the tree', async () => {
    const [t] = await elementsOf(
      h(
        'RCTView',
        { style: { opacity: 0.5 } },
        h('RCTText', { style: { opacity: 0.5 } }, 'a', h('RCTVirtualText', { style: { color: 'red' } }, 'b')),
      ),
    );
    assert.ok(t.kind === 'text' && t.mixedColors);
    assert.equal(t.opacity, 0.25);
  });

  it('names a touchable by its label, else by the text inside it', async () => {
    const [labelled, open, byText] = (
      await elementsOf([
        h(Pressable, {}, h('RCTView', { ...pressable, accessibilityLabel: 'Close', testID: 'close' }, h('RCTText', {}, 'x'))),
        h(Pressable, {}, h('RCTView', { ...pressable, 'aria-label': 'Open' })),
        h('RCTView', { ...pressable, accessibilityRole: 'button' }, h('RCTText', {}, 'Save'), h('RCTView', {}, h('RCTText', {}, ' draft'))),
      ])
    ).filter((e) => e.kind === 'touchable');
    assert.ok(labelled.kind === 'touchable');
    assert.deepEqual([labelled.name, labelled.label, labelled.path], ['Close', 'Close', 'Story > RCTView#close']);
    assert.ok(open.kind === 'touchable' && open.name === 'Open');
    assert.ok(byText.kind === 'touchable');
    assert.deepEqual([byText.name, byText.role, byText.label], ['Save draft', 'button', undefined]);
  });

  it('lists native children that may name a touchable, and leaves out what is hidden', async () => {
    const [icon, hiddenText] = (
      await elementsOf([
        h('RCTView', pressable, h('ViewManagerAdapter_SymbolModule', {})),
        h('RCTView', pressable, h('RCTView', { accessibilityElementsHidden: true }, h('RCTText', {}, 'secret'))),
      ])
    ).filter((e) => e.kind === 'touchable');
    assert.ok(icon.kind === 'touchable' && hiddenText.kind === 'touchable');
    assert.deepEqual([icon.name, icon.nativeChildren], ['', ['ViewManagerAdapter_SymbolModule']]);
    assert.equal(hiddenText.name, '', 'hidden text does not name its touchable');
  });

  it('marks what is hidden from assistive technology, and everything inside it', async () => {
    for (const hide of [
      { accessibilityElementsHidden: true },
      { importantForAccessibility: 'no-hide-descendants' },
      { 'aria-hidden': true },
    ]) {
      const els = await elementsOf(h('RCTView', hide, h('RCTView', pressable, h('RCTText', {}, 'Go'))));
      assert.deepEqual(
        els.map((e) => [e.kind, e.hidden]),
        [
          ['touchable', true],
          ['text', true],
        ],
        JSON.stringify(hide),
      );
    }
  });

  it('skips a touchable marked accessible={false}, and marks what is inside an accessible element', async () => {
    const els = await elementsOf([
      h('RCTView', { ...pressable, accessible: false }, h('RCTText', {}, 'Not focusable')),
      h('RCTView', { accessible: true }, h('RCTView', pressable, h('RCTText', {}, 'Inner'))),
    ]);
    assert.deepEqual(
      els.map((e) => [e.kind, e.kind === 'text' ? e.text : e.name, e.insideAccessible]),
      [
        ['text', 'Not focusable', undefined],
        ['touchable', 'Inner', true],
        ['text', 'Inner', true],
      ],
    );
  });

  it('reports images with their props, and skips display: none', async () => {
    const els = await elementsOf([
      h('RCTImageView', { accessible: true, accessibilityLabel: 'Logo', frame: { x: 1, y: 2, width: 40, height: 40 } }),
      h('RCTView', { style: { display: 'none' } }, h('RCTText', {}, 'gone')),
    ]);
    assert.equal(els.length, 1);
    assert.deepEqual([els[0].kind, els[0].frame], ['image', { x: 1, y: 2, width: 40, height: 40 }]);
  });

  it('carries disabled state and hitSlop', async () => {
    const [t] = await elementsOf(h('RCTView', { ...pressable, accessibilityState: { disabled: true }, hitSlop: 10 }));
    assert.ok(t.kind === 'touchable');
    assert.equal(t.disabled, true);
    assert.deepEqual(t.hitSlop, { top: 10, left: 10, bottom: 10, right: 10 });
  });
});
