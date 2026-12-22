// The report's data as the viewer reads it.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { createModel, getFolders, getStoryId, getToReview, getVariants, getWorst, type Item, type ReportData } from '../src/lib/model.ts';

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
  meta: { label: '', prLabel: '', prUrl: '', sha: '', generated: '', approvals: false, scale: 2 },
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
    assert.equal(model.scale, 2);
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

  it('groups the captures that failed by story and reason', () => {
    const failed = (id: string, theme: string, error: string) =>
      ({ key: `${id}__${theme}`, id, title: 'UI/Card', name: id, theme, side: 'head', error }) as const;
    const model = createModel({
      ...DATA,
      errors: [
        failed('a', 'dark', 'Timeout'),
        failed('a', 'light', 'Timeout'),
        failed('b', 'dark', 'Crash'),
        failed('b', 'light', 'Timeout'),
      ],
    });
    assert.deepEqual(
      model.failures.map(({ id, themes, error }) => [id, themes, error]),
      [
        ['a', ['dark', 'light'], 'Timeout'],
        ['b', ['dark'], 'Crash'],
        ['b', ['light'], 'Timeout'],
      ],
    );
    assert.equal(model.failedCount, 2, 'stories, not captures');
    assert.deepEqual(createModel(DATA).failures, []);
  });

  it("groups a story's themes, and finds the one to show", () => {
    const model = createModel(DATA);
    const ghost = model.byKey.get('ui-ghost__dark')!;
    assert.deepEqual(
      getVariants(model, ghost).map((i) => i.theme),
      ['light', 'dark'],
    );
    assert.equal(getWorst(model, ghost).key, 'ui-ghost__light');
    assert.deepEqual(
      getToReview(model, ghost).map((i) => i.theme),
      ['light'],
    );
  });
});
