// The collapsed folders of the story list, kept in this browser for each Storybook.

import { getFolders, type Model } from '../lib/model.ts';
import { getStored, getStoredSet, updateStoredSet } from '../lib/storage.ts';
import { getModel, viewerStore, type ViewerState } from './viewer.ts';

const { get, setState: set } = viewerStore;

export const getFolderPaths = (path: readonly string[]): string[] => path.map((_, n) => path.slice(0, n + 1).join('/'));

/** A short, stable name for a text (FNV-1a). */
const hashText = (text: string): string => {
  let hash = 0x811c9dc5;
  for (const char of text) hash = Math.imul(hash ^ (char.codePointAt(0) ?? 0), 0x01000193) >>> 0;
  return hash.toString(36);
};
/** What the reports of one Storybook share, whatever they changed: its repository (from the pull request's
 *  link), or else its top-level folders. */
const getReportName = (report: Model): string => {
  const repo = /^https?:\/\/[^/]+\/([^/]+\/[^/]+)\//.exec(report.meta.prUrl)?.[1];
  if (repo) return repo;
  const tops = new Set([...report.browsable, ...report.textOnly].map((item) => getFolders(item.title)[0] ?? ''));
  return hashText([...tops].sort().join('\n'));
};
/** The collapsed folders are kept per Storybook (every report opened from disk shares the page's storage). */
let collapsedKey = 'collapsed';
export const getCollapsedKey = (): string => collapsedKey;
export const keepCollapsedFor = (report: Model): void => {
  collapsedKey = `collapsed:${getReportName(report)}`;
};
const KEPT_COLLAPSED = 500;
export const readCollapsed = (): Set<string> => {
  if (getStored(collapsedKey) !== null) return getStoredSet(collapsedKey);
  // NOTE: reports before this kept one list for all: this one takes its own folders from it.
  const own = new Set(getModel().browsable.flatMap((item) => getFolderPaths(getFolders(item.title))));
  return new Set([...getStoredSet('collapsed')].filter((path) => own.has(path)));
};

export const setCollapsedPaths = (paths: readonly string[], isCollapsedNow: boolean): void => {
  const { list } = updateStoredSet(collapsedKey, {
    fallback: get().collapsed,
    keep: KEPT_COLLAPSED,
    update: (collapsed) => {
      // NOTE: newest last, so that the oldest drop off the front.
      paths.forEach((path) => collapsed.delete(path));
      if (isCollapsedNow) paths.forEach((path) => collapsed.add(path));
    },
  });
  set({ collapsed: list });
};

export const isCollapsed = (state: ViewerState, path: string): boolean => !state.query && state.collapsed.has(path);
// NOTE: a search shows every section open: a section toggled then would change nothing to see, and be kept.
export const toggleGroup = (path: string): void => {
  if (!get().query) setCollapsedPaths([path], !get().collapsed.has(path));
};
export const expandGroup = (path: string): void => {
  if (!get().query) setCollapsedPaths([path], false);
};
export const collapseGroup = (path: string): void => {
  if (!get().query) setCollapsedPaths([path], true);
};
