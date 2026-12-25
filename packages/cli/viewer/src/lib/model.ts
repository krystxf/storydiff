// The report's stories as the viewer reads them: which ones are browsable, how captures group into
// stories (one per theme each), and how stories file into Storybook's folder tree. Pure functions
// of the report data, with no DOM, so that Node can test them.

import type { A11yRule, CaptureError, DiffStatus, ReportData, ReportDataItem, ReportMeta } from '@storydiff/report-data';

export type { CaptureError, DiffStatus, ReportData, SnapshotRef } from '@storydiff/report-data';
export type Item = ReportDataItem;
export type Which = 'before' | 'after';

export const STATUSES = ['changed', 'added', 'removed', 'unchanged'] as const satisfies readonly DiffStatus[];
export const STATUS_LABEL = { changed: 'Changed', added: 'Added', removed: 'Removed', unchanged: 'Unchanged' } as const satisfies Record<
  DiffStatus,
  string
>;
export const isStatus = (value: string): value is DiffStatus => STATUSES.some((status) => status === value);
const getStatusRank = (status: DiffStatus): number => STATUSES.indexOf(status);

/** The folders of a title: "UI/Forms/Input" is the Input component in the Forms folder inside UI. */
export const getFolders = (title: string | undefined): string[] => {
  const parts = String(title || '')
    .split('/')
    .map((part) => part.trim())
    .filter(Boolean);
  return parts.length ? parts : ['Stories'];
};
/** Whether a story is filed under a folder. */
export const isInsideFolder = (title: string, path: readonly string[]): boolean => {
  const own = getFolders(title);
  return path.every((name, n) => own[n] === name);
};

/** What a story is captured in several of: the toolbar has a switch for each. */
export type Axis = 'theme' | 'device';

/** A story is captured once per theme and device: the story a capture belongs to. */
export const getStoryId = (item: Item): string =>
  item.id ?? (item.key.endsWith(`__${item.theme}`) ? item.key.slice(0, -(item.theme.length + 2)) : item.key);
const hasSnapshot = (item: Item): boolean => !!(item.snapshots?.after || item.snapshots?.before);
/** An unchanged story there is something to show of: rendered (web), or its screenshot (React Native). */
const isBrowsable = (item: Item): boolean => hasSnapshot(item) || !!item.images?.after;
/** How many elements violate the rules: a rule lists 20, and has every target when it found more (React Native). */
export const countElements = (rules: readonly A11yRule[]): number =>
  rules.reduce((sum, rule) => sum + (rule.allTargets?.length ?? rule.nodes.length), 0);
export const getIssueCount = (item: Item): number => countElements(item.a11y?.violations ?? []);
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
    let { kids } = root;
    parts.forEach((name, n) => {
      const kid = kids.get(name) ?? { name, path: parts.slice(0, n + 1).join('/'), kids: new Map<string, TreeNode>(), items: [] };
      kids.set(name, kid);
      ({ kids } = kid);
      if (n === parts.length - 1) kid.items.push(item);
    });
  });
  return root;
};

/** The stories of a tree in its order: a node's own stories, then its sub-folders'. */
const flattenTree = (node: TreeRoot): Item[] => [...node.kids.values()].flatMap((kid) => [...kid.items, ...flattenTree(kid)]);

export const countStories = (node: TreeNode): number =>
  node.items.length + [...node.kids.values()].reduce((n, kid) => n + countStories(kid), 0);

export type Model = {
  meta: ReportMeta;
  styles: Readonly<Record<string, string>>;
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
  /** The names of the devices, in the order they were asked for; none for the web. */
  devices: readonly string[];
  withIssues: readonly Item[];
  /** The captures that failed: not compared, and in none of the lists and counts here. */
  errors: readonly CaptureError[];
  /** The results a review decides about. */
  reviewed: readonly DiffStatus[];
  /** One capture per story that needs a decision, in the order of the list. */
  reviewStories: readonly Item[];
  byKey: ReadonlyMap<string, Item>;
  /** Each story's captures, by device and then theme. */
  variants: ReadonlyMap<string, readonly Item[]>;
  /** Each story's result: the worst of its captures' (changed before added, removed, unchanged). */
  storyStatus: ReadonlyMap<string, DiffStatus>;
  /** The stories (not the captures: a story is captured once per theme and device) by result. */
  count: Readonly<Record<DiffStatus, number>>;
  /** All the stories, the text-only ones too. */
  storyCount: number;
  /** How many stories could not be captured in some theme or on some device. */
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

const VISUAL = ['changed', 'added', 'removed'] as const satisfies readonly DiffStatus[];

export const createModel = (data: ReportData, reviewed: readonly DiffStatus[] = VISUAL): Model => {
  const { items } = data;
  const storyStatus = getStoryStatuses(items);
  const countOf = (status: DiffStatus): number => [...storyStatus.values()].filter((s) => s === status).length;
  const visual = items.filter((item) => item.status !== 'unchanged').sort((a, b) => getStatusRank(a.status) - getStatusRank(b.status));
  const unchanged = items.filter((item) => item.status === 'unchanged');
  const browsable = flattenTree(createTree([...visual, ...unchanged.filter(isBrowsable)]));
  const themes = [...new Set(browsable.map((item) => item.theme))];
  const devices = (data.meta.devices ?? []).map(({ name }) => name);
  const byDeviceAndTheme = (a: Item, b: Item): number =>
    devices.indexOf(a.device ?? '') - devices.indexOf(b.device ?? '') || themes.indexOf(a.theme) - themes.indexOf(b.theme);
  return {
    meta: data.meta,
    styles: data.styles || {},
    items,
    visual,
    unchanged,
    browsable,
    textOnly: unchanged.filter((item) => !isBrowsable(item)),
    themes,
    devices,
    withIssues: browsable.filter((item) => getIssueCount(item) > 0),
    errors: data.errors ?? [],
    reviewed,
    reviewStories: [...new Map(visual.filter((item) => reviewed.includes(item.status)).map((item) => [getStoryId(item), item])).values()],
    byKey: new Map(browsable.map((item) => [item.key, item])),
    variants: groupVariants([...browsable].sort(byDeviceAndTheme)),
    storyStatus,
    count: { changed: countOf('changed'), added: countOf('added'), removed: countOf('removed'), unchanged: countOf('unchanged') },
    storyCount: storyStatus.size,
    failedCount: new Set(data.errors?.map((error) => error.id)).size,
  };
};

/** Screenshot pixels per CSS pixel: a web story is captured at 2x, one on a device at its screen's scale. */
export const getScale = (model: Model, item: Item): number => model.meta.devices?.find(({ name }) => name === item.device)?.scale ?? 2;

/** A story's result, the worst of its captures'. */
export const getStoryStatus = (model: Model, item: Item): DiffStatus => model.storyStatus.get(getStoryId(item)) ?? item.status;
/** A story's captures, one per theme and device. */
export const getVariants = (model: Model, item: Item): readonly Item[] => model.variants.get(getStoryId(item)) ?? [item];
/** Of some captures of a story, the one most like what the reader looks at: on that device in that theme, else on the
 *  device, else in the theme. */
export const getNearest = (at: Partial<Pick<Item, Axis>>, items: readonly Item[]): Item | undefined =>
  items.find((v) => v.device === at.device && v.theme === at.theme) ??
  items.find((v) => v.device === at.device) ??
  items.find((v) => v.theme === at.theme) ??
  items[0];
/** What the switch of an axis offers for a story: the capture that each of its themes (or devices) opens. */
export const getChoices = (model: Model, item: Item, axis: Axis): Item[] => {
  const all = getVariants(model, item);
  return [...new Set(all.map((v) => v[axis]))].flatMap(
    (value) =>
      getNearest(
        { ...item, [axis]: value },
        all.filter((v) => v[axis] === value),
      ) ?? [],
  );
};
/** The capture with the most to look at: changed before added, removed, unchanged. */
export const getWorst = (model: Model, item: Item): Item =>
  getVariants(model, item).reduce((worst, v) => (getStatusRank(v.status) < getStatusRank(worst.status) ? v : worst));
/** The captures of a story that something happened in. */
export const getVisualVariants = (model: Model, item: Item): Item[] => getVariants(model, item).filter((v) => v.status !== 'unchanged');
/** A story's captures that need a look: the themes and devices it changed in. */
export const getToReview = (model: Model, item: Item): Item[] => getVariants(model, item).filter((v) => model.reviewed.includes(v.status));
/** The captures a decision about this story covers: every one that changed. */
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
