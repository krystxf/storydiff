// The report's stories as the viewer reads them: which ones are browsable, how captures group into
// stories (one per theme each), and how stories file into Storybook's folder tree. Pure functions
// of the report data, with no DOM, so that Node can test them.

import type { CaptureError, DiffStatus, ReportData, ReportDataItem, ReportMeta } from '@storydiff/report-data';

export type { DiffStatus, ReportData, SnapshotRef } from '@storydiff/report-data';
export type Item = ReportDataItem;
export type Which = 'before' | 'after';

export const STATUSES = ['changed', 'added', 'removed', 'unchanged'] as const satisfies readonly DiffStatus[];
export const STATUS_LABEL = { changed: 'Changed', added: 'Added', removed: 'Removed', unchanged: 'Unchanged' } as const satisfies Record<
  DiffStatus,
  string
>;
const getStatusRank = (status: DiffStatus): number => STATUSES.indexOf(status);

/** The folders of a title: "UI/Forms/Input" is the Input component in the Forms folder inside UI. */
export const getFolders = (title: string | undefined): string[] => {
  const parts = String(title || '')
    .split('/')
    .map((part) => part.trim())
    .filter(Boolean);
  return parts.length ? parts : ['Stories'];
};

/** A story is captured once per theme: the story a capture belongs to. */
export const getStoryId = (item: Item): string =>
  item.key.endsWith(`__${item.theme}`) ? item.key.slice(0, -(item.theme.length + 2)) : item.key;
const hasSnapshot = (item: Item): boolean => !!(item.snapshots?.after || item.snapshots?.before);
/** An unchanged story there is something to show of: rendered (web), or its screenshot, which a
 *  React Native report keeps for a story with accessibility issues to outline on it. */
const isBrowsable = (item: Item): boolean => hasSnapshot(item) || !!item.images?.after;
/** Violating elements axe found in a story (the list is cut at 20 per rule). */
export const getIssueCount = (item: Item): number => item.a11y?.violations.reduce((n, rule) => n + rule.nodes.length, 0) ?? 0;
export const getNewIssueCount = (item: Item): number => item.a11y?.newNodes ?? 0;

export type TreeNode = {
  name: string;
  path: string;
  kids: Map<string, TreeNode>;
  items: Item[];
};
export type TreeRoot = Pick<TreeNode, 'kids'>;

/** Stories filed as in Storybook. Folders and components keep the order in which they first appear. */
export const createTree = (list: readonly Item[]): TreeRoot => {
  const root: TreeRoot = { kids: new Map() };
  list.forEach((item) => {
    const parts = getFolders(item.title);
    const node = parts.reduce<TreeRoot | TreeNode>((parent, name, n) => {
      if (!parent.kids.has(name)) parent.kids.set(name, { name, path: parts.slice(0, n + 1).join('/'), kids: new Map(), items: [] });
      return parent.kids.get(name)!;
    }, root);
    (node as TreeNode).items.push(item);
  });
  return root;
};

/** The stories of a tree in its order: a node's own stories, then its sub-folders'. */
const flattenTree = (node: TreeRoot): Item[] => [...node.kids.values()].flatMap((kid) => [...kid.items, ...flattenTree(kid)]);

export const countStories = (node: TreeNode): number =>
  node.items.length + [...node.kids.values()].reduce((n, kid) => n + countStories(kid), 0);

/** A story that could not be captured, in the themes that failed the same way. */
export type CaptureFailure = Pick<CaptureError, 'id' | 'title' | 'name' | 'side' | 'error'> & { themes: string[] };
const groupFailures = (errors: readonly CaptureError[]): CaptureFailure[] => {
  const failures = new Map<string, CaptureFailure>();
  errors.forEach(({ id, title, name, theme, side, error }) => {
    const key = [id, side, error].join('\0');
    const known = failures.get(key);
    if (known) known.themes.push(theme);
    else failures.set(key, { id, title, name, side, error, themes: [theme] });
  });
  return [...failures.values()];
};

export type Model = {
  meta: ReportMeta;
  styles: Readonly<Record<string, string>>;
  /** Screenshots are taken at this scale. */
  scale: number;
  items: readonly Item[];
  /** What a reviewer looks at: changed, added and removed captures, in that order. */
  visual: readonly Item[];
  unchanged: readonly Item[];
  /** Every capture that can be opened, in the order of the tree. */
  browsable: readonly Item[];
  /** Unchanged captures without a snapshot: a plain text list. */
  textOnly: readonly Item[];
  /** The themes, in the order they first appear. */
  themes: readonly string[];
  withIssues: readonly Item[];
  /** One capture per story that needs a decision, in the order of the list. */
  reviewStories: readonly Item[];
  byKey: ReadonlyMap<string, Item>;
  variants: ReadonlyMap<string, readonly Item[]>;
  /** Each story's result: the worst of its themes' (changed before added, removed, unchanged). */
  storyStatus: ReadonlyMap<string, DiffStatus>;
  /** The stories (not the captures: a story is captured once per theme) by result. */
  count: Readonly<Record<DiffStatus, number>>;
  /** All the stories, the text-only ones too. */
  storyCount: number;
  /** What could not be captured, and so is in none of the above. */
  failures: readonly CaptureFailure[];
  /** How many stories that is. */
  failedCount: number;
};

const groupVariants = (browsable: readonly Item[]): Map<string, Item[]> =>
  browsable.reduce((map, item) => map.set(getStoryId(item), [...(map.get(getStoryId(item)) ?? []), item]), new Map<string, Item[]>());

/** How many stories the captures are of. */
export const countStoriesOf = (items: readonly Item[]): number => new Set(items.map(getStoryId)).size;

const getStoryStatuses = (items: readonly Item[]): Map<string, DiffStatus> =>
  items.reduce((map, item) => {
    const known = map.get(getStoryId(item));
    return known && getStatusRank(known) <= getStatusRank(item.status) ? map : map.set(getStoryId(item), item.status);
  }, new Map<string, DiffStatus>());

export const createModel = (data: ReportData): Model => {
  const { items } = data;
  const storyStatus = getStoryStatuses(items);
  const visual = items.filter((item) => item.status !== 'unchanged').sort((a, b) => getStatusRank(a.status) - getStatusRank(b.status));
  const unchanged = items.filter((item) => item.status === 'unchanged');
  const browsable = flattenTree(createTree([...visual, ...unchanged.filter(isBrowsable)]));
  return {
    meta: data.meta,
    styles: data.styles || {},
    scale: data.meta.scale || 2,
    items,
    visual,
    unchanged,
    browsable,
    textOnly: unchanged.filter((item) => !isBrowsable(item)),
    themes: [...new Set(browsable.map((item) => item.theme))],
    withIssues: browsable.filter((item) => getIssueCount(item) > 0),
    reviewStories: [...new Map(visual.map((item) => [getStoryId(item), item])).values()],
    byKey: new Map(browsable.map((item) => [item.key, item])),
    variants: groupVariants(browsable),
    storyStatus,
    count: Object.fromEntries(STATUSES.map((status) => [status, [...storyStatus.values()].filter((s) => s === status).length])) as Record<
      DiffStatus,
      number
    >,
    storyCount: storyStatus.size,
    failures: groupFailures(data.errors ?? []),
    failedCount: new Set(data.errors?.map((error) => error.id)).size,
  };
};

/** A story's result, the worst of its themes'. */
export const getStoryStatus = (model: Model, item: Item): DiffStatus => model.storyStatus.get(getStoryId(item)) ?? item.status;
/** A story's captures, one per theme. */
export const getVariants = (model: Model, item: Item): readonly Item[] => model.variants.get(getStoryId(item)) ?? [item];
/** The capture with the most to look at: changed before added, removed, unchanged. */
export const getWorst = (model: Model, item: Item): Item =>
  getVariants(model, item).reduce((worst, v) => (getStatusRank(v.status) < getStatusRank(worst.status) ? v : worst));
/** A story's captures that need a look: the themes it changed in. */
export const getToReview = (model: Model, item: Item): Item[] => getVariants(model, item).filter((v) => v.status !== 'unchanged');
/** The captures a decision about this story covers: every theme it changed in. */
export const getStoryLooks = (model: Model, item: Item): string[] =>
  getToReview(model, item)
    .map((v) => v.look)
    .filter((look): look is string => !!look);

/** The version a single capture shows: the old one when only it exists (a removed story). */
export const getSingleWhich = (item: Item): Which => (item.images && !item.images.after ? 'before' : 'after');
/** Which snapshots a mode's layers need. */
const getNeededSnapshots = (item: Item, mode: string): Which[] => (mode === 'single' ? [getSingleWhich(item)] : ['before', 'after']);
/** Every layer the mode needs has a snapshot: the story shows rendered (else on its screenshots). */
export const hasSnapshots = (item: Item, mode: string): boolean =>
  getNeededSnapshots(item, mode).every((which) => !!item.snapshots?.[which]);
