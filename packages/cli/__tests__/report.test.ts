// The files that one step of a run writes and another reads: what fits their schemas, and what is refused by name.

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';

import * as Effect from 'effect/Effect';
import type * as Schema from 'effect/Schema';

import { listStories, readJson, readVersion, storiesOf } from '../src/lib.ts';
import { reportDataSchema, reviewStateSchema } from '../src/report-data.ts';
import { captureInfoSchema, manifestSchema, reportSchema, snapshotSchema } from '../src/report.ts';
import { reviewListSchema } from '../src/review/result.ts';
import { item, reportOf } from './evaluate.ts';
import { ok, script, tempDir } from './helpers.ts';

const dir = tempDir('storydiff-report-files-');
const file = path.join(dir, 'file.json');
const read = (schema: Schema.ConstraintDecoder<unknown>, value: unknown): Promise<unknown> => {
  fs.writeFileSync(file, JSON.stringify(value));
  return Effect.runPromise(readJson(file, schema));
};

const story = { id: 'ui-card--default', title: 'UI/Card', name: 'Default', theme: 'dark' };
const node = { target: ['iframe', ['#host', 'button']], html: '<button>', failureSummary: 'no name' };
const rule = { id: 'button-name', impact: null, help: 'Buttons need a name', helpUrl: 'https://example.com', nodes: [node] };
const device = { name: 'iPhone 18 Pro Max', os: 'iOS 26.5', udid: 'A-1', scale: 3 };
const report = reportOf([item({})]);
const snapshot = {
  html: '<p>',
  css: ['p {}'],
  htmlAttrs: { lang: 'en' },
  bodyAttrs: {},
  w: 1280,
  h: 20.5,
  page: { x: 0, y: 0, w: 1280, h: 720 },
};

const shot = { src: 'data:image/png;base64,AA==', w: 2, h: 2 };
const meta = {
  label: '',
  prLabel: '',
  prUrl: '',
  sha: '',
  generated: '',
  devices: [{ name: 'iPhone 18 Pro Max', scale: 3 }],
  live: { head: 'http://127.0.0.1:1', base: null },
};
const captured = {
  ...story,
  key: 'k',
  status: 'changed',
  images: { before: shot, after: shot },
  snapshots: { after: snapshot },
  a11y: null,
};
const page = { meta, totals: report.totals, items: [captured], styles: { ab12: 'p {}' } };
const state = { revision: 1, approved: ['a'], rejected: { b: 'no' }, changedSince: [], ended: 'submitted' };

describe('the files of a run', () => {
  const files: { name: string; schema: Schema.ConstraintDecoder<unknown>; good: unknown; bad: unknown; at: string }[] = [
    {
      name: 'manifest.json',
      schema: manifestSchema,
      good: [
        { ...story, file: 'a.png', storyFile: 'src/a.tsx', a11y: { violations: [rule], incomplete: [] } },
        { ...story, device: 'iPhone 17', file: null, error: 'x' },
      ],
      bad: [{ ...story, file: 3 }],
      at: '[0]["file"]',
    },
    { name: 'a snapshot', schema: snapshotSchema, good: snapshot, bad: { ...snapshot, css: 'p {}' }, at: '["css"]' },
    {
      name: 'report.json',
      schema: reportSchema,
      good: { ...report, platform: 'ios', devices: [device], errors: [{ ...story, key: 'k', side: 'both', error: 'x' }] },
      bad: { ...report, items: [{ ...item({}), status: 'new' }] },
      at: '["items"][0]["status"]',
    },
    {
      name: 'STORYDIFF_CAPTURE',
      schema: captureInfoSchema,
      good: { platform: 'ios', devices: [device] },
      bad: { platform: 'tv' },
      at: '["platform"]',
    },
    {
      name: 'review.json',
      schema: reviewListSchema,
      good: { items: [{ ...story, look: 'a', key: 'k' }] },
      bad: { items: [{ ...story, key: 'k' }] },
      at: '["items"][0]["look"]',
    },
    {
      name: 'the data in the HTML report',
      schema: reportDataSchema,
      good: page,
      bad: { ...page, items: [{ ...captured, images: { after: 'a.png' } }] },
      at: '["items"][0]["images"]["after"]',
    },
    { name: 'the state of a review', schema: reviewStateSchema, good: state, bad: { ...state, ended: 'stopped' }, at: '["ended"]' },
  ];
  for (const { name, schema, good, bad, at } of files) {
    it(`reads ${name}, and says where it does not fit`, async () => {
      assert.deepEqual(await read(schema, good), good);
      await assert.rejects(read(schema, bad), ({ message }: Error) => message.startsWith(`${file}: `) && message.endsWith(`at ${at}`));
    });
  }

  it('names the file that is no JSON, and the one that is not there', async () => {
    fs.writeFileSync(file, '{');
    await assert.rejects(Effect.runPromise(readJson(file, reportSchema)), { message: `${file}: Expected a valid JSON string` });
    await assert.rejects(Effect.runPromise(readJson(path.join(dir, 'none.json'), reportSchema)), /ENOENT.*none\.json/);
  });

  it("reads Storybook's index and a package.json, and refuses what is none", async () => {
    const [index, pkg] = [path.join(dir, 'index.json'), path.join(dir, 'package.json')];
    fs.writeFileSync(index, JSON.stringify({ v: 5, entries: { a: { ...story, type: 'story', tags: [] }, b: { ...story, type: 'docs' } } }));
    fs.writeFileSync(pkg, '{"version":"1.2.3"}');
    const { theme: _, ...listed } = story;
    assert.deepEqual(await Effect.runPromise(listStories(dir)), [{ ...listed, importPath: undefined }]);
    assert.equal(await Effect.runPromise(readVersion(pkg)), '1.2.3');
    fs.writeFileSync(index, '{"stories":{}}');
    fs.writeFileSync(pkg, '{"version":1}');
    await assert.rejects(Effect.runPromise(listStories(dir)), { message: `${index}: Missing key\n  at ["entries"]` });
    await assert.rejects(Effect.runPromise(readVersion(pkg)), { message: `${pkg}: Expected string\n  at ["version"]` });
  });

  it('lists the stories without the names to skip', () => {
    const entries = {
      a: { type: 'story', id: 'ui-button--primary', title: 'UI/Button', name: 'Primary' },
      b: { type: 'docs', id: 'ui-button--docs', title: 'UI/Button', name: 'Docs' },
      c: { type: 'story', id: 'ui-button--all-variants', title: 'UI/Button', name: 'All Variants' },
      d: { type: 'story', id: 'ui-button--small-variants', title: 'UI/Button', name: 'Small Variants' },
    };
    const ids = (ignored?: string) => storiesOf({ entries }, ignored).map(({ id }) => id);
    assert.deepEqual(ids(), ['ui-button--primary', 'ui-button--small-variants'], 'from the start of the name or after a space');
    assert.deepEqual(ids(' prim ,variants'), []);
    assert.deepEqual(ids('').length, 3);
  });

  it('html-report.ts --record-url adds the address, and keeps what other scripts wrote', () => {
    const written = { ...report, build: { run: 1, attempt: 2 }, items: [{ ...item({}), later: 'x' }] };
    fs.writeFileSync(file, JSON.stringify(written));
    const url = 'https://github.com/o/r/actions/runs/1/artifacts/2';
    ok(script('html-report.ts', ['--report', file, '--record-url', url], dir, { GITHUB_STEP_SUMMARY: '' }));
    assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), { ...written, htmlReportUrl: url });
  });
});
