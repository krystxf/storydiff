// Outlining the elements axe found, in the rendered frame that shows the version the issues were
// found in. A snapshot's frame is same-origin and runs no script, so this page can reach into it: it
// gets a style once, and the elements get a data-storydiff-a11y attribute ("all" faint, "active"
// strong). Pointing at an issue in the panel makes its elements active; clicking pins one.

import type { A11yNode } from '@storydiff/report-data';

import type { Item } from '../../../lib/model.ts';

const ATTRIBUTE = 'data-storydiff-a11y';
const STYLE_ID = 'storydiff-a11y-style';
/** The same width on screen at any zoom: the stage puts its zoom on the frame's root (stores/viewport.ts). */
const px = (n: number): string => `calc(${n}px / var(--storydiff-zoom, 1))`;
const CSS =
  `[${ATTRIBUTE}="all"]{outline:${px(1)} dashed rgba(229,72,77,.75)!important;outline-offset:${px(2)}!important}` +
  `[${ATTRIBUTE}="active"]{outline:${px(2)} solid #e5484d!important;outline-offset:${px(2)}!important;background-color:rgba(229,72,77,.15)!important}`;

type SelectorPart = { before: string; text: string };

/** Split a selector at its top-level combinators: [{ before: ' > ', text: '.card' }, …]. */
export const splitSelector = (selector: string): SelectorPart[] => {
  // NOTE: a character scanner (quotes, escapes, brackets); imperative because each character depends on the state so far.
  const parts: SelectorPart[] = [];
  let depth = 0;
  let quote = '';
  let text = '';
  let before = '';
  for (let n = 0; n < selector.length; n++) {
    const c = selector.charAt(n);
    if (quote) {
      text += c;
      if (c === '\\') text += selector[++n] ?? '';
      else if (c === quote) quote = '';
    } else if (c === '"' || c === "'") {
      quote = c;
      text += c;
    } else if (c === '\\') {
      text += c + (selector[++n] ?? '');
    } else if (c === '(' || c === '[') {
      depth++;
      text += c;
    } else if (c === ')' || c === ']') {
      depth--;
      text += c;
    } else if (!depth && (/\s/.test(c) || c === '>' || c === '+' || c === '~')) {
      if (text) {
        parts.push({ before, text });
        text = '';
        before = '';
      }
      before += c;
    } else text += c;
  }
  if (text) parts.push({ before, text });
  return parts;
};

const getInnermost = (target: unknown): unknown => (Array.isArray(target) ? getInnermost(target[target.length - 1]) : target);

/** The selectors to try for an axe target, best first. The target is as the page had it; a snapshot keeps the
 *  story's root only, so leading parts that do not match are dropped one by one. */
export const getTargetSelectors = (target: A11yNode['target']): string[] => {
  // NOTE: an iframe or a shadow root nests the target: the innermost one is in the story.
  const selector = getInnermost(target);
  if (typeof selector !== 'string') return [];
  const parts = splitSelector(selector);
  const shorter = parts.slice(1).map((_, from) =>
    parts
      .slice(from + 1)
      .map((part, n) => (n ? part.before : '') + part.text)
      .join(''),
  );
  return [selector, ...shorter];
};

const querySafely = (doc: Document, selector: string): Element | null => {
  try {
    return doc.querySelector(selector);
  } catch {
    // NOTE: not a selector this browser reads.
    return null;
  }
};
const findTarget = (doc: Document, target: A11yNode['target']): Element | null =>
  getTargetSelectors(target).reduce<Element | null>((found, selector) => found ?? querySafely(doc, selector), null);

const unwrapSingle = (target: unknown): unknown => (Array.isArray(target) && target.length === 1 ? unwrapSingle(target[0]) : target);
/** The target as the panel shows it. */
export const formatTarget = (node: A11yNode): string => {
  const target = unwrapSingle(node.target);
  return (Array.isArray(target) ? target.flat() : [target]).join(' ');
};

const getFrameDocument = (frame: HTMLIFrameElement): Document | null => {
  try {
    return frame.contentDocument;
  } catch {
    return null;
  }
};

const addStyle = (doc: Document): void => {
  if (doc.getElementById(STYLE_ID)) return;
  const style = doc.createElement('style');
  style.id = STYLE_ID;
  style.textContent = CSS;
  doc.head.append(style);
};

export type Outlines = { item: Item | null; isOn: boolean; active: readonly A11yNode[] };

/** Outline the issues of the open story in the stage's frames, or take every outline away. */
export const paintOutlines = (stage: HTMLElement | null, { item, isOn, active }: Outlines): void => {
  const which = item?.status === 'removed' ? 'before' : 'after';
  const rules = item?.a11y?.violations ?? [];
  const frames = stage ? [...stage.querySelectorAll<HTMLIFrameElement>(`iframe.layer-${which}, iframe.layer-only`)] : [];
  frames
    .map(getFrameDocument)
    .filter((doc): doc is Document => !!doc?.body)
    .forEach((doc) => {
      doc.querySelectorAll(`[${ATTRIBUTE}]`).forEach((el) => el.removeAttribute(ATTRIBUTE));
      if (!isOn || !item) return;
      addStyle(doc);
      rules.flatMap((rule) => rule.nodes).forEach((node) => findTarget(doc, node.target)?.setAttribute(ATTRIBUTE, 'all'));
      active.forEach((node) => findTarget(doc, node.target)?.setAttribute(ATTRIBUTE, 'active'));
    });
};
