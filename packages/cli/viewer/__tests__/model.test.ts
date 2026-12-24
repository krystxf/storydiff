/* oxlint-disable typescript/no-unsafe-type-assertion */
// The report's data as the viewer reads it.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
  createModel,
  getChoices,
  getFolders,
  getIssueCount,
  getNearest,
  getScale,
  getSingleWhich,
  getStoryId,
  getToReview,
  getVariants,
  getWorst,
  hasSnapshots,
  type Item,
  type ReportData,
} from '../src/lib/model.ts';

const capture = (name: string, theme: string, status: Item['status'], extra: Partial<Item> = {}): Item => ({
  key: `ui-${name.toLowerCase()}__${theme}`,
  title: 'UI/Button',
  name,
  theme,
  status,
  ...extra,
});
const SNAPSHOT = { after: { html: '', css: [], w: 10, h: 10 } } as unknown as Item['snapshots'];
const DATA: ReportData = {
  meta: { label: '', prLabel: '', prUrl: '', sha: '', generated: '' },
  totals: { changed: 2, added: 1, removed: 0, unchanged: 3 },
  styles: {},
  items: [
    capture('Ghost', 'dark', 'unchanged', { snapshots: SNAPSHOT }),
    capture('Primary', 'dark', 'changed'),
    capture('Primary', 'light', 'unchanged', { snapshots: SNAPSHOT }),
    capture('New', 'dark', 'added'),
    capture('Old', 'dark', 'unchanged'),
    capture('Ghost', 'light', 'changed'),
  ],
};

describe('the model', () => {
  it('reads folders and story ids', () => {
    assert.deepEqual(getFolders('UI/ Forms /Input'), ['UI', 'Forms', 'Input']);
    assert.deepEqual(getFolders(''), ['Stories']);
    assert.equal(getStoryId(capture('Primary', 'dark', 'changed')), 'ui-primary');
  });

  it('counts every element of a rule, also the ones it does not list', () => {
    const rule = (nodes: number, all?: number) => ({
      id: 'r',
      impact: null,
      help: '',
      helpUrl: '',
      nodes: Array.from({ length: nodes }, (_, i) => ({ target: [`${i}`], html: '', failureSummary: '' })),
      ...(all && { allTargets: Array.from({ length: all }, (_, i) => `${i}`) }),
    });
    const a11y = { violations: [rule(20, 25), rule(2)], incomplete: [], newViolations: [], newNodes: 0 };
    assert.equal(getIssueCount(capture('Primary', 'dark', 'unchanged', { a11y })), 27);
    assert.equal(getIssueCount(capture('Primary', 'dark', 'unchanged')), 0);
  });

  it('orders what to look at first, and keeps unchanged stories without a snapshot as text', () => {
    const model = createModel(DATA);
    assert.deepEqual(
      model.visual.map((i) => i.key),
      ['ui-primary__dark', 'ui-ghost__light', 'ui-new__dark'],
    );
    assert.deepEqual(
      model.textOnly.map((i) => i.key),
      ['ui-old__dark'],
    );
    assert.deepEqual(model.themes, ['dark', 'light']);
    assert.deepEqual(model.reviewStories.map(getStoryId), ['ui-primary', 'ui-ghost', 'ui-new']);
    // Stories, by their worst theme: Primary and Ghost changed in one theme each, New added, Old unchanged.
    assert.deepEqual(model.count, { changed: 2, added: 1, removed: 0, unchanged: 1 });
    assert.equal(model.storyCount, 4);
  });

  it('opens an unchanged story that has only its new screenshot, with nothing to decide (React Native)', () => {
    const shot = { src: 'data:image/png;base64,', w: 8, h: 8 };
    const kept = capture('Kept', 'light', 'unchanged', { images: { after: shot } });
    const model = createModel({ ...DATA, items: [capture('Primary', 'light', 'changed'), kept] });
    assert.deepEqual(
      model.browsable.map((i) => i.name),
      ['Primary', 'Kept'],
    );
    assert.deepEqual(model.textOnly, []);
    assert.deepEqual(
      model.reviewStories.map((i) => i.name),
      ['Primary'],
    );
    assert.equal(getSingleWhich(kept), 'after');
    assert.equal(hasSnapshots(kept, 'single'), false);
  });

  it('keeps captures that failed out of the counts, and lists them', () => {
    const error = { key: 'ui-bad__dark', id: 'ui-bad', title: 'UI/Bad', name: 'Bad', theme: 'dark', side: 'head', error: 'boom' } as const;
    const model = createModel({ ...DATA, errors: [error] });
    assert.deepEqual(model.errors, [error]);
    assert.equal(model.storyCount, 4);
    assert.deepEqual(createModel(DATA).errors, []);
  });

  it('opens an unchanged story with a screenshot (React Native, with issues to outline)', () => {
    const shot = { src: 'data:,', w: 30, h: 60 };
    const model = createModel({ ...DATA, items: [...DATA.items, capture('Icon', 'dark', 'unchanged', { images: { after: shot } })] });
    assert.deepEqual(
      model.textOnly.map((i) => i.key),
      ['ui-old__dark'],
    );
    assert.ok(model.browsable.some((i) => i.key === 'ui-icon__dark'));
  });

  it('counts the stories that could not be captured, not the captures', () => {
    const failed = (id: string, theme: string) =>
      ({ key: `${id}__${theme}`, id, title: 'UI/Card', name: id, theme, side: 'head', error: 'Timeout' }) as const;
    const errors = [failed('a', 'dark'), failed('a', 'light'), failed('b', 'dark')];
    assert.equal(createModel({ ...DATA, errors }).failedCount, 2);
    assert.equal(createModel(DATA).failedCount, 0);
  });

  it("groups a story's themes, and finds the one to show", () => {
    const model = createModel(DATA);
    const ghost = model.byKey.get('ui-ghost__dark')!;
    assert.deepEqual(
      getVariants(model, ghost).map((i) => i.theme),
      ['dark', 'light'],
    );
    assert.equal(getWorst(model, ghost).key, 'ui-ghost__light');
    assert.deepEqual(
      getToReview(model, ghost).map((i) => i.theme),
      ['light'],
    );
  });

  it('switches the theme and the device of a story apart from each other', () => {
    const on = (device: string, theme: string): Item => ({
      ...capture('Card', theme, 'changed'),
      id: 'ui-card',
      key: `${device}__${theme}`,
      device,
    });
    const [pixel, dark, light] = [on('Pixel', 'light'), on('iPhone', 'dark'), on('iPhone', 'light')];
    const devices = [
      { name: 'iPhone', scale: 3 },
      { name: 'Pixel', scale: 2.625 },
    ];
    const model = createModel({ ...DATA, meta: { ...DATA.meta, devices }, items: [pixel, dark, light] });
    assert.deepEqual(getVariants(model, pixel), [light, dark, pixel], 'in the order the devices were named, then by theme');
    assert.equal(model.storyCount, 1);
    assert.deepEqual(getChoices(model, dark, 'device'), [dark, pixel], 'Pixel has no dark capture: its light one');
    assert.deepEqual(getChoices(model, pixel, 'device'), [light, pixel], 'the theme stays');
    assert.deepEqual(getChoices(model, pixel, 'theme'), [pixel, dark], 'the dark one is on the iPhone');
    assert.equal(getNearest({ device: 'none', theme: 'dark' }, [pixel, dark, light]), dark);
    assert.deepEqual([getScale(model, pixel), getScale(model, capture('Web', 'dark', 'changed'))], [2.625, 2]);
  });
});
