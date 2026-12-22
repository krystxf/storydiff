// The README of a docs page has no classes of its own, so they are added to its HTML as it is
// rendered: Tailwind utilities, like the rest of the site.

import type { Element, Root, RootContent } from 'hast';

import { LINK_CLASSES } from './classes';

/** How each element looks, wherever it is. */
const elementClasses: Readonly<Record<string, string>> = {
  a: LINK_CLASSES,
  h2: 'text-subheading font-bold',
  h3: 'text-title font-bold',
  ul: 'list-disc pl-[1.3em]',
  ol: 'list-decimal pl-[1.3em]',
  code: 'rounded-xs bg-surface-high px-1.5 py-0.5 text-[0.86em]',
  pre: 'max-w-full overflow-x-auto rounded-lg p-5 text-small leading-[1.6]',
  blockquote: 'rounded-lg bg-tertiary-container px-5 py-4 text-on-tertiary-container',
  table: 'block max-w-full overflow-x-auto border-separate border-spacing-0 text-detail',
  th: 'bg-surface-high px-4 py-2.5 text-left align-top font-semibold whitespace-nowrap first:rounded-s-[14px] last:rounded-e-[14px]',
  // NOTE: wrap-normal undoes the article's wrap-anywhere: a narrow table scrolls instead of breaking
  // words. The last column, a description in every README table, keeps a readable width.
  td: 'border-b border-outline-variant px-4 py-2.5 text-left align-top wrap-normal last:min-w-[min(20rem,80vw)]',
  kbd: 'rounded-xs bg-surface-highest px-1.75 py-0.5 text-[0.82em] font-medium',
  img: 'rounded-md',
};
/** Code in a code block is the block's text. */
const CODE_IN_PRE_CLASSES = '';
/** Code in a table is a flag, an input or a value: it stays on one line, and the table scrolls. */
const CODE_IN_TABLE_CLASSES = `${elementClasses.code} whitespace-nowrap`;
/** Code in a quote sits on the quote's color. */
const CODE_IN_QUOTE_CLASSES = 'rounded-xs bg-quote-code px-1.5 py-0.5 text-[0.86em]';

/** Blocks with room above and below them, the way a browser spaces them by default. */
const spacedTags: ReadonlySet<string> = new Set(['ul', 'ol', 'pre', 'blockquote']);

/**
 * The room above an element (em, so it follows the text size): 1em between the blocks of the
 * page, more above a heading, less between list items and between the paragraphs of a quote,
 * none above the first block.
 */
const getSpaceAbove = (tag: string, parent: string | undefined, isFirst: boolean): string => {
  if (!parent && isFirst) return '';
  if (!isFirst && tag === 'li') return 'mt-[0.35em]';
  if (!isFirst && parent === 'blockquote') return 'mt-[0.7em]';
  if (tag === 'h2') return 'mt-[2em]';
  if (tag === 'h3') return 'mt-[1.6em]';
  if (!parent || spacedTags.has(tag)) return 'mt-[1em]';
  return '';
};

const getElementClasses = (tag: string, ancestors: readonly string[]): string | undefined => {
  if (tag !== 'code') return elementClasses[tag];
  if (ancestors.includes('pre')) return CODE_IN_PRE_CLASSES;
  if (ancestors.includes('blockquote')) return CODE_IN_QUOTE_CLASSES;
  if (ancestors.includes('td') || ancestors.includes('th')) return CODE_IN_TABLE_CLASSES;
  return elementClasses.code;
};

const addClassesToChildren = (node: Root | Element, ancestors: readonly string[]) => {
  const parent = ancestors.at(-1);
  const children = (node.children as RootContent[]).filter((child): child is Element => child.type === 'element');
  children.forEach((child, index) => {
    const tag = child.tagName;
    const isPageBlock = !parent;
    const classes = [
      getElementClasses(tag, ancestors),
      getSpaceAbove(tag, parent, index === 0),
      spacedTags.has(tag) && 'mb-[1em]',
      // The page's own blocks keep to a readable measure; code and tables take the full width.
      isPageBlock && tag !== 'pre' && tag !== 'table' && 'max-w-[76ch]',
    ].filter((name): name is string => Boolean(name));
    if (classes.length > 0) {
      const own = child.properties.className;
      child.properties.className = [...(Array.isArray(own) ? own.map(String) : []), ...classes];
    }
    addClassesToChildren(child, [...ancestors, tag]);
  });
};

/** A rehype transform: utility classes on every element of a rendered README. */
export const addProseClasses = (tree: Root) => {
  addClassesToChildren(tree, []);
};

const promoteChildHeadings = (node: Root | Element) => {
  for (const child of node.children as RootContent[]) {
    if (child.type !== 'element') continue;
    const level = /^h([3-6])$/.exec(child.tagName)?.[1];
    if (level) child.tagName = `h${Number(level) - 1}`;
    promoteChildHeadings(child);
  }
};

/**
 * A rehype transform for a README section shown as a page of its own: its ### headings are the
 * page's sections, so they become h2 (and so on down) under the page's h1. It runs after
 * addProseClasses, so they keep the look they had.
 */
export const promoteHeadings = (tree: Root) => {
  promoteChildHeadings(tree);
};
