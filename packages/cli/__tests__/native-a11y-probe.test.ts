// The in-app probe (src/native-a11y/probe.ts) on fake React fiber trees: what it collects from a
// rendered story, without React Native. The fibers carry only the fields the probe reads (tag,
// type, memoizedProps, stateNode, child, sibling, return), as React 19 lays them out.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { checkNativeA11y } from '../src/native-a11y/check.ts';
import { collect } from '../src/native-a11y/probe.ts';
import type { NativeElement, NativeFrame, NativeTree } from '../src/native-a11y/types.ts';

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
const SAFE_AREA: NativeFrame = { x: 0, y: 47, width: 390, height: 763 };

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
    // A Paper host instance measures itself, Fabric's manager measures its node; React Native passes x, y, width, height.
    stateNode: isHost
      ? { node: frame ?? FRAME, measureInWindow: (cb: (...xywh: number[]) => void) => cb(...Object.values(frame ?? FRAME)) }
      : null,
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
 * Mount `story` under the probe as React would: a HostRoot, the app's root view (390×844), Storybook's
 * view in its safe area, the probe's class fiber (its instance's `_reactInternals`), then the story.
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
  const view = fiberOf(h('RCTView', { frame: SAFE_AREA }), app);
  app.child = view;
  const probe: Fiber = {
    tag: 1,
    type: class Probe {},
    memoizedProps: {},
    stateNode: instance,
    child: null,
    sibling: null,
    return: view,
    alternate: null,
  };
  view.child = probe;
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
  it('reports the view that Storybook draws the story in', async () => {
    const tree = await collect(mount(h('RCTText', {}, 'Hi')), 'test--story', 'ios');
    assert.deepEqual(tree.area, SAFE_AREA);
  });

  it('reports top-level text with its declared style, nested spans as part of it', async () => {
    const [t, ...rest] = await elementsOf(
      h(
        'RCTView',
        { style: { backgroundColor: '#fff' } },
        h('RCTText', { style: [{ color: '#333', fontSize: 16 }, { fontWeight: 'bold' }] }, 'Hello ', h('RCTVirtualText', {}, 'world')),
      ),
    );
    assert.equal(rest.length, 0, 'the nested span is not an element of its own');
    assert.ok(t?.kind === 'text');
    assert.deepEqual(
      [t.text, t.color, t.fontSize, t.fontWeight, t.backgroundColor, t.path],
      ['Hello world', '#333', 16, 'bold', '#fff', 'Story > RCTView > RCTText'],
    );
    assert.equal(t.mixedColors, undefined);
  });

  it('reads a color written as a number, 0xRRGGBBAA', async () => {
    const [t] = await elementsOf(h('RCTText', { style: { color: 0x00_cc_cc_ff, backgroundColor: 0xff_ff_ff_80 } }, 'Hi'));
    assert.ok(t?.kind === 'text');
    assert.deepEqual([t.color, t.backgroundColor], ['#00ccccff', '#ffffff80']);
  });

  it('does not know the background of text on a system color, whatever is behind that', async () => {
    const card = { style: { backgroundColor: { semantic: ['systemBackground'] } } };
    const [t] = await elementsOf(h('RCTView', { style: { backgroundColor: '#fff' } }, h('RCTView', card, h('RCTText', {}, 'Hello'))));
    assert.ok(t?.kind === 'text');
    assert.equal(t.backgroundColor, undefined);
  });

  it("checks text at React Native's default 14 pt when no style sets a size, and at its smallest span", async () => {
    const sizes = async (story: Node) => (await elementsOf(story)).map((e) => e.kind === 'text' && e.fontSize);
    assert.deepEqual(await sizes(h('RCTView', { style: { fontSize: 30 } }, h('RCTText', {}, 'Plain'))), [14]);
    assert.deepEqual(await sizes(h('RCTText', { style: { fontSize: 18 } }, 'Big ', h('RCTVirtualText', {}, 'inherits'))), [18]);
    assert.deepEqual(
      await sizes(h('RCTText', { style: { fontSize: 18 } }, 'Big ', h('RCTVirtualText', { style: { fontSize: 11 } }, 'fine print'))),
      [11],
    );
    assert.deepEqual(await sizes(h('RCTText', {}, 'Body ', h('RCTVirtualText', { style: { fontSize: 30 } }, 'shout'))), [14]);
    assert.deepEqual(
      await sizes(h('RCTText', { style: { fontSize: 18 } }, 'Big', h('RCTVirtualText', { style: { fontSize: 8 } }))),
      [18],
      'an empty span',
    );
  });

  it('checks nested text at the size and weight of its span that is the least large text', async () => {
    const span = (style: object, words: string) => h('RCTVirtualText', { style }, words);
    const fontOf = async (style: object, ...children: (Node | string)[]) => {
      const [t] = await elementsOf(h('RCTText', { style }, ...children));
      return t?.kind === 'text' && [t.fontSize, t.fontWeight];
    };
    assert.deepEqual(await fontOf({}, ' ', span({ fontSize: 30 }, 'Title')), [30, undefined], 'the parent draws nothing');
    assert.deepEqual(await fontOf({ fontSize: 20, fontWeight: 700 }, 'Bold ', span({ fontWeight: '400' }, 'regular')), [20, '400']);
    assert.deepEqual(await fontOf({ fontSize: 20 }, span({ fontWeight: 'bold' }, 'Bold')), [20, 'bold']);
    // Both are large text: 20 pt regular, which is not, is in neither.
    assert.deepEqual(await fontOf({ fontSize: 20, fontWeight: 'bold' }, 'Bold ', span({ fontSize: 30, fontWeight: 'normal' }, 'big')), [
      20,
      'bold',
    ]);
  });

  it('notes nested spans with colors of their own, and multiplies opacity down the tree', async () => {
    const [t] = await elementsOf(
      h(
        'RCTView',
        { style: { opacity: 0.5 } },
        h('RCTText', { style: { opacity: 0.5 } }, 'a', h('RCTVirtualText', { style: { color: 'red' } }, 'b')),
      ),
    );
    assert.ok(t?.kind === 'text' && t.mixedColors);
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
    assert.ok(labelled?.kind === 'touchable');
    assert.deepEqual([labelled.name, labelled.label, labelled.path], ['Close', 'Close', 'Story > RCTView#close']);
    assert.ok(open?.kind === 'touchable' && open.name === 'Open');
    assert.ok(byText?.kind === 'touchable');
    assert.deepEqual([byText.name, byText.role, byText.label], ['Save draft', 'button', undefined]);
  });

  it('lists native children that may name a touchable, and leaves out what is hidden', async () => {
    const [icon, hiddenText] = (
      await elementsOf([
        h('RCTView', pressable, h('ViewManagerAdapter_SymbolModule', {})),
        h('RCTView', pressable, h('RCTView', { accessibilityElementsHidden: true }, h('RCTText', {}, 'secret'))),
      ])
    ).filter((e) => e.kind === 'touchable');
    assert.ok(icon?.kind === 'touchable' && hiddenText?.kind === 'touchable');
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
    assert.deepEqual([els[0]?.kind, els[0]?.frame], ['image', { x: 1, y: 2, width: 40, height: 40 }]);
  });

  it("measures through Fabric's manager in an app that has one", async (t) => {
    const nativeFabricUIManager = {
      top: 50,
      measureInWindow(node: NativeFrame, done: (...xywh: number[]) => void) {
        done(node.x, node.y + this.top, node.width, node.height);
      },
    };
    Object.assign(globalThis, { nativeFabricUIManager });
    t.after(() => Reflect.deleteProperty(globalThis, 'nativeFabricUIManager'));
    const [text] = await elementsOf(h('RCTText', { frame: { x: 1, y: 2, width: 30, height: 4 } }, 'Hi'));
    assert.deepEqual(text?.frame, { x: 1, y: 52, width: 30, height: 4 });
  });

  it('reports the tallest vertical scroll view, with the height of what it scrolls', async () => {
    const list = (height: number, content: number, props: Record<string, unknown> = {}) =>
      h(
        'RCTScrollView',
        { ...props, frame: { x: 0, y: 0, width: 390, height } },
        h('RCTPullToRefreshControl', { frame: { x: 0, y: 0, width: 390, height: 60 } }),
        h(() => null, {}, h('RCTScrollContentView', { frame: { x: 0, y: 0, width: 390, height: content } }, 'rows')),
      );
    const scrollOf = async (...story: Node[]) => (await collect(mount(story), 'test--story', 'ios')).scroll;
    assert.deepEqual(await scrollOf(list(100, 900), h('RCTView', {}, list(600, 2000)), list(700, 700, { horizontal: true })), {
      height: 600,
      content: 2000,
    });
    assert.equal(await scrollOf(h('RCTView', {})), undefined);
    assert.equal(
      await scrollOf(list(600, 2000), h('RCTView', {}, h('ModalHostView', {}))),
      undefined,
      'a Modal does not move with the story',
    );
  });

  it('lays the story out higher when it is asked to, in the view that Storybook draws it in', async (t) => {
    const set: unknown[] = [];
    const nativeFabricUIManager = {
      measureInWindow: (node: NativeFrame, done: (...xywh: number[]) => void) => done(...xywh(node)),
      setNativeProps: (node: unknown, style: unknown) => void set.push(node, style),
    };
    const xywh = (f: NativeFrame): [number, number, number, number] => [f.x, f.y, f.width, f.height];
    Object.assign(globalThis, { nativeFabricUIManager });
    t.after(() => Reflect.deleteProperty(globalThis, 'nativeFabricUIManager'));
    const story = mount(h('RCTText', {}, 'Hi'));
    await collect(story, 'test--story', 'ios');
    assert.deepEqual(set, [], 'a story is left alone until then');
    await collect(story, 'test--story', 'ios', { height: 2000, shift: -300 });
    assert.deepEqual(set, [SAFE_AREA, { minHeight: 2000, transform: [{ translateY: -300 }] }]);
  });

  it('carries disabled state and hitSlop', async () => {
    const [t] = await elementsOf(h('RCTView', { ...pressable, accessibilityState: { disabled: true }, hitSlop: 10 }));
    assert.ok(t?.kind === 'touchable');
    assert.equal(t.disabled, true);
    assert.deepEqual(t.hitSlop, { top: 10, left: 10, bottom: 10, right: 10 });
  });
});

/** What ScrollView puts on its host view: the responder handlers that track a drag. */
const scrolling = { onResponderGrant: press, onResponderRelease: press, onResponderReject: press, onStartShouldSetResponder: press };
/** A blank 3x screenshot of the app's window, for the checks that do not look at pixels. */
const blank = { width: 390 * 3, height: 844 * 3, data: new Uint8Array(390 * 3 * 844 * 3 * 4).fill(255) };
const check = async (story: Node | Node[], platform = 'ios') => {
  const tree: NativeTree = await collect(mount(story), 'test--story', platform);
  return checkNativeA11y(tree, blank, { scale: 3 });
};
/** The rules each result list has; contrast left out (the blank screenshot has no text drawn on it). */
const ruleIds = (r: { violations: { id: string }[]; incomplete: { id: string }[] }) => {
  const ids = (rules: { id: string }[]) => rules.map((v) => v.id).filter((id) => id !== 'native-text-contrast');
  return { violations: ids(r.violations), incomplete: ids(r.incomplete) };
};

describe('native-a11y probe: what counts as a touchable', () => {
  const list = (...children: Node[]) =>
    h(
      'RCTScrollView',
      { ...scrolling, frame: { x: 0, y: 0, width: 390, height: 844 } },
      h('RCTScrollContentView', { frame: { x: 0, y: 0, width: 390, height: 2000 } }, ...children),
    );

  it('is not a scroll view, which only tracks drags', async () => {
    for (const type of ['RCTScrollView', 'AndroidHorizontalScrollView', 'AndroidScrollView']) {
      const els = await elementsOf(h(type, scrolling, h('RCTText', {}, 'Row')));
      assert.deepEqual(
        els.map((e) => e.kind),
        ['text'],
        type,
      );
    }
    // A list without text was a critical "touchable without a name".
    assert.deepEqual(ruleIds(await check(list(h('RCTView', { style: { height: 40 } })))), { violations: [], incomplete: [] });
  });

  it('leaves a small button in a scroll view to the platform minimum, not "too close to another target"', async () => {
    const button = h('RCTView', { ...pressable, accessibilityLabel: 'Close', frame: { x: 40, y: 80, width: 20, height: 20 } });
    const r = await check(list(button));
    assert.deepEqual(ruleIds(r), { violations: ['native-target-size-hig'], incomplete: [] });
    assert.match(r.violations[0]?.nodes[0]?.failureSummary ?? '', /far enough from other targets for WCAG 2\.5\.8/);
  });

  it('is not a text input, which TextInput makes pressable to focus it', async () => {
    for (const type of ['RCTSinglelineTextInputView', 'RCTMultilineTextInputView', 'AndroidTextInput']) {
      const els = await elementsOf(h(type, { ...pressable, placeholder: 'Email' }));
      assert.ok(!els.some((e) => e.kind === 'touchable'), type);
    }
  });

  it('is a Pressable, a Touchable or a Text with onPress inside a scroll view', async () => {
    const els = await elementsOf(list(h('RCTView', pressable, h('RCTText', {}, 'Row')), h('RCTText', { onClick: press }, 'Link')));
    assert.deepEqual(
      els.filter((e) => e.kind === 'touchable').map((e) => e.kind === 'touchable' && e.name),
      ['Row', 'Link'],
    );
  });
});

describe('native-a11y probe: text inputs', () => {
  const input = (props: Record<string, unknown>) =>
    h('RCTSinglelineTextInputView', { ...pressable, frame: { x: 20, y: 100, width: 300, height: 48 }, ...props });
  const label = h('RCTText', { nativeID: 'email-label', frame: { x: 20, y: 60, width: 300, height: 30 } }, 'Email');

  it('are named by accessibilityLabel or aria-label', async () => {
    for (const props of [{ accessibilityLabel: 'Email' }, { 'aria-label': 'Email' }]) {
      assert.deepEqual(ruleIds(await check(input({ ...props, placeholder: 'you@example.com' }))), { violations: [], incomplete: [] });
    }
    const [e] = await elementsOf(input({ accessibilityLabel: 'Email', placeholder: 'you@example.com' }));
    assert.ok(e?.kind === 'input');
    assert.deepEqual([e.name, e.placeholder], ['Email', 'you@example.com']);
  });

  it('need review when only a placeholder names them', async () => {
    const r = await check(input({ placeholder: 'Email' }));
    assert.deepEqual(ruleIds(r), { violations: [], incomplete: ['native-input-name'] });
    assert.match(r.incomplete[0]?.nodes[0]?.failureSummary ?? '', /only its placeholder "Email" names it: read while the field is empty/);
    assert.match(r.incomplete[0]?.nodes[0]?.html ?? '', /placeholder="Email"/);
  });

  it('are a critical violation with no label and no placeholder', async () => {
    const r = await check(input({}));
    assert.deepEqual(ruleIds(r), { violations: ['native-input-name'], incomplete: [] });
    assert.equal(r.violations[0]?.impact, 'critical');
    // Multiline and Android inputs too; a hidden one is left alone.
    assert.deepEqual(ruleIds(await check(h('RCTMultilineTextInputView', { frame: { x: 0, y: 0, width: 300, height: 90 } }))).violations, [
      'native-input-name',
    ]);
    assert.deepEqual(ruleIds(await check(h('AndroidTextInput', { frame: { x: 0, y: 0, width: 300, height: 56 } }), 'android')).violations, [
      'native-input-name',
    ]);
    assert.deepEqual(ruleIds(await check(h('RCTView', { 'aria-hidden': true }, input({})))), { violations: [], incomplete: [] });
  });

  it('are named by a Text that accessibilityLabelledBy points at, on Android only', async () => {
    for (const by of [{ accessibilityLabelledBy: 'email-label' }, { 'aria-labelledby': 'email-label' }]) {
      const story = [label, h('AndroidTextInput', { ...by, frame: { x: 20, y: 100, width: 300, height: 56 } })];
      assert.deepEqual(ruleIds(await check(story, 'android')), { violations: [], incomplete: [] });
    }
    const ios = await check([label, input({ accessibilityLabelledBy: 'email-label' })]);
    assert.deepEqual(ruleIds(ios), { violations: [], incomplete: ['native-input-name'] });
    assert.match(
      ios.incomplete.find((rule) => rule.id === 'native-input-name')!.nodes[0]?.failureSummary ?? '',
      /points at "Email", but it names a field on Android only/,
    );
    // A nativeID that labels nothing names nothing.
    assert.deepEqual(
      ruleIds(
        await check(h('AndroidTextInput', { accessibilityLabelledBy: 'nope', frame: { x: 0, y: 0, width: 300, height: 56 } }), 'android'),
      ).violations,
      ['native-input-name'],
    );
  });

  it('are touch targets', async () => {
    const r = await check(input({ accessibilityLabel: 'Code', frame: { x: 20, y: 100, width: 80, height: 30 } }));
    assert.deepEqual(ruleIds(r), { violations: ['native-target-size-hig'], incomplete: [] });
  });
});
