// Review data put into a report that is already built (review-slot.ts), on reports of html-report.ts.
//
//   pnpm --filter storydiff-cli test

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { before, describe, it } from 'node:test';
import { isDeepStrictEqual } from 'node:util';

import type { ReviewData } from '../src/review-data.ts';
import { ok, script, tempDir, type Result } from './helpers.ts';

const OPEN = '<script type="application/json" id="review-data">';
const EMPTY = `${OPEN}</script>`;
/** What a story, a comment or a stylesheet could say to be taken for the element, or to end it. */
const HOSTILE = `${OPEN}{"from":"a story"}</script><!-- --> id="review-data" $& $' \u2028\u2029 \ud83d\ude00 \u017e`;

const tmp = tempDir('storydiff-slot-');

describe('review-slot.ts', () => {
  const file = path.join(tmp, 'storydiff-report.html');
  let built = '';

  before(() => {
    const snapshot = {
      html: HOSTILE,
      css: [HOSTILE],
      htmlAttrs: {},
      bodyAttrs: { title: HOSTILE },
      w: 1,
      h: 1,
      page: { x: 0, y: 0, w: 1280, h: 720 },
    };
    fs.writeFileSync(path.join(tmp, 'snapshot.json'), JSON.stringify(snapshot));
    const item = {
      key: 'a__light',
      id: 'a',
      title: HOSTILE,
      name: HOSTILE,
      theme: 'light',
      status: 'unchanged',
      snapshots: { after: 'snapshot.json' },
    };
    const report = { totals: { changed: 0, added: 0, removed: 0, unchanged: 1 }, items: [item], minPixels: 0, threshold: 0 };
    fs.writeFileSync(path.join(tmp, 'report.json'), JSON.stringify(report));
    ok(script('html-report.ts', ['--report', path.join(tmp, 'report.json'), '--out', file], tmp, { PR_NUMBER: HOSTILE }));
    built = fs.readFileSync(file, 'utf8');
  });

  /** Run the script on a copy of `html`. */
  const fill = (html: string | Buffer, json: string): { result: Result; html: Buffer } => {
    const copy = path.join(tmp, 'copy.html');
    const data = path.join(tmp, 'data.json');
    fs.writeFileSync(copy, html);
    fs.writeFileSync(data, json);
    const result = script('review-slot.ts', ['--report', copy, '--data', data], tmp);
    return { result, html: fs.readFileSync(copy) };
  };
  const filled = (html: string | Buffer, value: unknown): Buffer => {
    const { result, html: after } = fill(html, JSON.stringify(value));
    ok(result);
    return after;
  };
  const refused = (html: string, json: string, message: RegExp): void => {
    const { result, html: after } = fill(html, json);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, message);
    assert.equal(after.toString(), html, 'the report is left as it was');
  };

  it('finds one empty element in a new report, whatever its stories say', () => {
    assert.equal(built.split(EMPTY).length, 2);
    assert.equal(built.split(OPEN).length, 2);
  });

  it('replaces what the element holds and nothing else', () => {
    const [head, tail] = built.split(EMPTY);
    assert.equal(filled(built, { a: 1 }).toString(), `${head}${OPEN}{"a":1}</script>${tail}`);
  });

  it('writes text that cannot end the element, and that reads back as it was', () => {
    const [head = '', tail = ''] = built.split(EMPTY);
    const html = filled(built, { message: HOSTILE }).toString();
    const json = html.slice(head.length + OPEN.length, html.length - tail.length - '</script>'.length);
    assert.doesNotMatch(json, /</);
    assert.deepEqual(JSON.parse(json), { message: HOSTILE });
  });

  it('gives the same bytes when run again, and forgets the data it replaces', () => {
    const once = filled(built, { message: HOSTILE });
    assert.ok(filled(once, { message: HOSTILE }).equals(once));
    assert.ok(filled(filled(built, { message: `${HOSTILE} and more` }), { message: HOSTILE }).equals(once));
  });

  it('writes the new report beside the old one and puts it in its place, never into it', () => {
    const dir = path.join(tmp, 'place');
    const [report, old, data] = [path.join(dir, 'report.html'), path.join(dir, 'old.html'), path.join(dir, 'data.json')];
    fs.mkdirSync(dir);
    fs.writeFileSync(report, built);
    fs.linkSync(report, old); // a second name of the same file: it would change with it
    fs.writeFileSync(data, '{"a":1}');
    ok(script('review-slot.ts', ['--report', report, '--data', data], dir));
    assert.equal(fs.readFileSync(old, 'utf8'), built);
    assert.ok(fs.readFileSync(report, 'utf8').includes(`${OPEN}{"a":1}</script>`));
    assert.deepEqual(fs.readdirSync(dir).toSorted(), ['data.json', 'old.html', 'report.html']);
  });

  it('keeps every byte of a large report, also those that are not UTF-8', () => {
    const [head = '', tail = ''] = built.split(EMPTY);
    const more = Buffer.alloc(100 * 1024 * 1024, 0xff);
    const html = filled(Buffer.concat([Buffer.from(head), more, Buffer.from(EMPTY), more, Buffer.from(tail)]), { a: 1 });
    const slot = Buffer.from(`${OPEN}{"a":1}</script>`);
    assert.ok(html.equals(Buffer.concat([Buffer.from(head), more, slot, more, Buffer.from(tail)])));
  });

  describe('with more comments than a report takes', () => {
    /** What the report should hold of a review: all of it, only the feedback that counts, or only what was decided. */
    type Shown = 'all' | 'counting' | 'decided';
    const comment = { login: 'ann', editedAt: 1, url: 'https://x.test/1', avatar: 'https://x.test/a.png', profile: 'https://x.test/ann' };
    const about = { story: 'a__light', look: 'a'.repeat(16), verdict: 'rejected' } as const;
    const reviewOf = (counting: string, other: string, shown: Shown): ReviewData => ({
      build: { run: 1, attempt: 1, at: 1 },
      api: 'https://api.github.com',
      server: 'https://github.com',
      repository: 'acme/app',
      isPrivate: false,
      pullRequest: 7,
      commit: 'c'.repeat(40),
      commentId: 1,
      decision: {
        status: 'failure',
        hasAllComments: shown === 'all',
        stories: [
          {
            key: 'a__light',
            state: 'rejected',
            rule: 'no-owners',
            owners: { users: [], teams: [], emails: [] },
            awaited: ['ben'],
            feedback: [
              { message: other, standing: 'no-write-access', isCounting: false } as const,
              { message: counting, standing: 'writer', isCounting: true } as const,
            ]
              .filter(({ isCounting }) => shown === 'all' || (shown === 'counting' && isCounting))
              .map(({ message, standing, isCounting }) => ({
                comment,
                entry: { ...about, message },
                standing,
                isCounting,
                isCurrent: true,
                isDeciding: isCounting,
              })),
          },
        ],
        unreadable: shown === 'all' ? [{ comment, reason: other }] : [],
        unreadableLines: [{ line: 1, text: 'a b' }],
      },
    });
    const inReport = (html: Buffer): unknown => JSON.parse(html.toString().split(OPEN)[1]?.split('</script>')[0] ?? '');

    const table: [what: string, counting: string, other: string, shown: Shown][] = [
      ['keeps them just below the limit', 'x'.repeat(990_000), 'x'.repeat(500_000), 'all'],
      ['leaves out first what counts for nothing', 'cut off', 'x'.repeat(1_000_000), 'counting'],
      ['keeps what counts just below the limit', 'x'.repeat(1_990_000), 'x'.repeat(10_000), 'counting'],
      ['leaves out all of them when what counts is too much', 'x'.repeat(2_000_000), '', 'decided'],
      ['counts what escaping adds', '<'.repeat(400_000), '', 'decided'],
      ['counts bytes, not characters', '\u017e'.repeat(1_100_000), '', 'decided'],
      ['takes more than a string can hold once it is escaped', '<'.repeat(90_000_000), '', 'decided'],
    ];
    for (const [what, counting, other, shown] of table) {
      it(what, () => {
        const { result, html } = fill(built, JSON.stringify(reviewOf(counting, other, 'all')));
        ok(result);
        // Not deepEqual(): the difference between texts this long takes it minutes to print.
        assert.ok(isDeepStrictEqual(inReport(html), reviewOf(counting, other, shown)));
        const warning = {
          all: /^$/,
          counting: /^::warning .*more than 2 MB.*only the comments that count/,
          decided: /^::warning .*only what was decided/,
        };
        assert.match(result.stdout, warning[shown]);
        assert.ok(html.length < built.length + 2_000_100);
      });
    }
  });

  it('refuses a report of an older version, also one whose stories name the element', () => {
    refused(built.replace(EMPTY, ''), '{}', /no place for review data: an older version of storydiff built it/);
  });

  it('refuses a report with two such elements, or one that is cut short', () => {
    refused(built.replace(EMPTY, EMPTY + EMPTY), '{}', /more than one place for review data/);
    refused(built.slice(0, built.indexOf(EMPTY) + OPEN.length), '{}', /cut short/);
  });

  it('refuses data that is not JSON, and a call without its files', () => {
    refused(built, '{"a":', /JSON/);
    const result = script('review-slot.ts', [], tmp);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /usage: review-slot\.ts/);
  });
});
