// Good and broken report.json files for report-check.ts. native-core and the CLI each run this
// table against their own copy of it, and against their own evaluate.ts.

const item = {
  id: 'ui-button--primary',
  title: 'UI/Button',
  name: 'Primary',
  platform: 'ios',
  theme: 'light',
  key: 'ui-button--primary__light',
  status: 'changed',
  images: { before: 'b.png', after: 'a.png', diff: 'd.png' },
  look: 'aaaaaaaaaaaaaaaa',
};
const unchanged = { ...item, key: 'ui-card--default__light', title: 'UI/Card', name: 'Default', status: 'unchanged', images: undefined };
const error = { ...unchanged, status: undefined, side: 'head', error: 'story did not render' };
const NONE = { changed: 0, added: 0, removed: 0, unchanged: 0 };
const report = { totals: { ...NONE, unchanged: 1 }, items: [unchanged], minPixels: 20, threshold: 0.1 };
/** A report of the unchanged story and one more, a changed one unless `over` and `totals` say otherwise. */
const withItem = (over: object, totals: object = { changed: 1 }): string =>
  JSON.stringify({ ...report, totals: { ...report.totals, ...totals }, items: [unchanged, { ...item, ...over }] });
const withTotals = (totals: object): string => JSON.stringify({ ...report, totals });
const withError = (over: object): string => JSON.stringify({ ...report, errors: [{ ...error, ...over }] });

export const GOOD_REPORTS: { name: string; json: string }[] = [
  { name: 'nothing changed', json: JSON.stringify(report) },
  { name: 'no stories', json: JSON.stringify({ ...report, totals: NONE, items: [] }) },
  { name: 'changed', json: withItem({}) },
  { name: 'added', json: withItem({ status: 'added', images: { after: 'a.png' } }, { added: 1 }) },
  { name: 'removed', json: withItem({ status: 'removed', images: { before: 'b.png' } }, { removed: 1 }) },
  { name: 'a failed capture', json: withError({}) },
  { name: 'a story with its file', json: withItem({ file: 'apps/web/src/[id]/Käse Button.stories.tsx' }) },
  { name: 'a story whose file is not known', json: withItem({ file: null }) },
  { name: 'a removed story with its file', json: withItem({ status: 'removed', file: 'Button.stories.tsx' }, { removed: 1 }) },
  { name: 'fields of a newer version', json: JSON.stringify({ ...report, items: [{ ...unchanged, new: 1 }], new: { a: [1] } }) },
];

/** Values that are no path from the repository's root, with how the error shows them. */
const BAD_FILES: [string, unknown, string?][] = [
  ['a list', ['a.tsx']],
  ['empty', ''],
  ['a path with ./', './src/a.tsx'],
  ['a path with ../', '../../etc/passwd'],
  ['a path with .. inside', 'src/../../a.tsx'],
  ['an absolute path', '/etc/passwd'],
  ['a path with //', 'src//a.tsx'],
  ['a folder', 'src/'],
  ['backslashes', 'src\\a.tsx'],
  ['a line end', 'src/a.tsx\n::error::x'],
  ['an escape sequence', 'src/\u001b[2Ja.tsx'],
  ['a C1 control character', 'src/\u009b2Ja.tsx'],
  ['an enormous path', 'a'.repeat(4097), `"${'a'.repeat(39)}`],
];

const STATUSES = 'one of changed, added, removed, unchanged';
export const BROKEN_REPORTS: { name: string; json: string; message: string }[] = [
  { name: 'cut-off JSON', json: withItem({}).slice(0, -20), message: 'not valid JSON' },
  { name: 'a list', json: '[]', message: 'the report is [], expected an object' },
  { name: 'null', json: 'null', message: 'the report is null, expected an object' },
  { name: 'no totals', json: JSON.stringify({ ...report, totals: undefined }), message: 'totals is missing, expected an object' },
  { name: 'empty totals', json: withTotals({}), message: 'totals.changed is missing, expected 0, the number of such items' },
  {
    name: 'more changes in the totals than in the items',
    json: withTotals({ ...NONE, unchanged: 1, changed: 3 }),
    message: 'totals.changed is 3, expected 0, the number of such items',
  },
  {
    name: 'fewer changes in the totals than in the items',
    json: withItem({}, { changed: 0 }),
    message: 'totals.changed is 0, expected 1, the number of such items',
  },
  {
    name: 'a total that is a string',
    json: withTotals({ ...NONE, unchanged: '1' }),
    message: 'totals.unchanged is "1", expected 1, the number of such items',
  },
  { name: 'no items', json: JSON.stringify({ ...report, items: undefined }), message: 'items is missing, expected a list' },
  { name: 'items not a list', json: JSON.stringify({ ...report, items: {} }), message: 'items is {}, expected a list' },
  {
    name: 'an item that is not an object',
    json: JSON.stringify({ ...report, items: [unchanged, 'x'] }),
    message: 'items[1] is "x", expected an object',
  },
  { name: 'an item that is null', json: JSON.stringify({ ...report, items: [null] }), message: 'items[0] is null, expected an object' },
  { name: 'an unknown status', json: withItem({ status: 'chnaged' }), message: `items[1].status is "chnaged", expected ${STATUSES}` },
  {
    name: 'a status named like a method',
    json: withItem({ status: 'toString' }),
    message: `items[1].status is "toString", expected ${STATUSES}`,
  },
  { name: 'a status in a list', json: withItem({ status: ['changed'] }), message: `items[1].status is ["changed"], expected ${STATUSES}` },
  { name: 'no status', json: withItem({ status: undefined }), message: `items[1].status is missing, expected ${STATUSES}` },
  { name: 'an item without a key', json: withItem({ key: undefined }), message: 'items[1].key is missing, expected a string' },
  { name: 'an item without a title', json: withItem({ title: undefined }), message: 'items[1].title is missing, expected a string' },
  { name: 'an item with a number for a name', json: withItem({ name: 1 }), message: 'items[1].name is 1, expected a string' },
  { name: 'an item without a theme', json: withItem({ theme: undefined }), message: 'items[1].theme is missing, expected a string' },
  {
    name: 'two items with one key',
    json: withItem({ key: unchanged.key }),
    message: `items[1].key is "${unchanged.key}", expected a key that no other item has`,
  },
  {
    name: 'a changed item without images',
    json: withItem({ images: undefined }),
    message: 'items[1].images is missing, expected an object',
  },
  {
    name: 'a changed item without its diff',
    json: withItem({ images: { before: 'b.png', after: 'a.png' } }),
    message: 'items[1].images.diff is missing, expected a string',
  },
  ...BAD_FILES.map(([name, file, shown = JSON.stringify(file)]) => ({
    name: `a file that is ${name}`,
    json: withItem({ file }),
    message: `items[1].file is ${shown}, expected ${typeof file === 'string' ? "a path from the repository's root" : 'a string'}`,
  })),
  {
    name: 'errors not a list',
    json: JSON.stringify({ ...report, errors: { length: 0 } }),
    message: 'errors is {"length":0}, expected a list',
  },
  { name: 'errors null', json: JSON.stringify({ ...report, errors: null }), message: 'errors is null, expected a list' },
  {
    name: 'an error that is not an object',
    json: JSON.stringify({ ...report, errors: [1] }),
    message: 'errors[0] is 1, expected an object',
  },
  { name: 'an error without a title', json: withError({ title: undefined }), message: 'errors[0].title is missing, expected a string' },
  { name: 'an error without a name', json: withError({ name: undefined }), message: 'errors[0].name is missing, expected a string' },
  { name: 'an error without a reason', json: withError({ error: undefined }), message: 'errors[0].error is missing, expected a string' },
  { name: 'an error on no side', json: withError({ side: 'left' }), message: 'errors[0].side is "left", expected one of base, head, both' },
];
