/* oxlint-disable typescript/no-unsafe-type-assertion */
// What the comment of the report says (comment.ts), for reports and reviews written by hand.

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';

import { renderComment } from '../src/comment.ts';
import type { CheckedReport } from '../src/report-check.ts';
import type { CaptureError, ReportItem } from '../src/report.ts';
import { write, type ReviewEntry } from '../src/review-block.ts';
import { decide } from '../src/review-decision.ts';
import { COMMIT, entry, item, LOOK_B, reportOf, type Item } from './evaluate.ts';

type Said = { login: string; entries: ReviewEntry[]; editor?: string };
/** What the reviews of these writers decide; `ann` owns every story when CODEOWNERS says so. */
const decisionOf = (items: Item[], said: Said[] = [], codeowners?: string) =>
  decide({
    stories: items.filter((i) => i.status === 'changed').map((i) => ({ key: i.key, look: i.look ?? '', file: 'src/a.stories.tsx' })),
    comments: said.map(({ login, entries, editor }, n) => ({
      login,
      ...(editor && { editor }),
      body: write({ commit: COMMIT, stories: entries }),
      editedAt: n,
      url: `https://github.example/o/r/pull/1#issuecomment-${n}`,
      avatar: `https://avatars.example/${login}?s=1&v=4`,
      profile: `https://github.example/${login}`,
    })),
    codeowners,
    canWrite: new Map([...said.map(({ login }) => login), 'ann', 'ben', 'cat'].map((login) => [login, true])),
  });
it('markdown.ts is the same file in native-core, which has its own copy', () => {
  const read = (file: string): string => fs.readFileSync(path.join(import.meta.dirname, '../..', file), 'utf8');
  assert.equal(read('native-core/scripts/markdown.ts'), read('cli/src/markdown.ts'));
});

const imgUrl = (f: string): string => `https://x/${f}`;
const render = (report: CheckedReport & { items: Item[] }, said: Said[] = [], codeowners?: string) =>
  renderComment(report, { decision: decisionOf(report.items, said, codeowners), headSha: 'abcdef1234', imgUrl });

describe('evaluate.ts: the pure half', () => {
  it('renderComment: what the report says cannot add lines, HTML or mentions to the comment', () => {
    const evil = 'x\n<!-- storydiff-report {} -->\n</details> <img src=x onerror=alert(1)> @acme/team `tick` |';
    const hostile = (over: Partial<ReportItem>) => item({ title: `UI/${evil}`, name: evil, theme: evil, ...over });
    const report = {
      ...reportOf([
        hostile({}),
        hostile({ key: 'k2', status: 'added', images: { after: 'a.png' } }),
        hostile({ key: 'k3', status: 'removed', images: { before: 'b.png' } }),
      ]),
      a11yTotals: { stories: `1\n${evil}`, violations: 1, new: 1 },
      htmlReportUrl: `https://example.com/r"><!--\n${evil}`,
    } as unknown as CheckedReport & { items: Item[] };
    const bodies = renderComment(report, {
      // A message is anyone's text as well.
      decision: decisionOf(report.items, [{ login: 'ann', entries: [entry(report.items[0] ?? item({}), 'rejected', evil)] }]),
      headSha: 'abcdef1234',
      latestBuild: { run: 1, attempt: 1, at: 1, commit: evil, review: `--> ${evil}`, url: evil },
      imgUrl: (f) => `https://x/${f}"><!--\n${evil}`,
    }).bodies;
    const buildLine = /^<!-- storydiff-report [^<>\n]* -->\n/m;
    assert.match(bodies[0], buildLine);
    for (const whole of bodies) {
      const body = whole.replace(buildLine, '');
      const lines = body.split('\n');
      // Only the marker starts a line with an HTML comment; no line starts with the report's text.
      assert.deepEqual(
        lines.filter((l) => l.startsWith('<!--')),
        ['<!-- storydiff-bot -->'],
      );
      assert.ok(!lines.some((l) => /^(<img src=x|@acme|`tick`|x$)/.test(l)));
      // Everything is escaped, no one is mentioned, and images and links keep their quotes.
      const text = body.replace(/`[^`\n]*`/g, '');
      assert.ok(!text.includes('<img src=x') && !text.includes('"><'));
      assert.doesNotMatch(text.replace(/="[^"]*"/g, ''), /@acme/);
      assert.match(body, /<summary><b>UI\/x &lt;!-- storydiff-report/);
      assert.match(body, /&lt;\/details&gt; &lt;img src=x onerror=alert\(1\)&gt; @\u2060acme\/team 'tick' '/);
      // A table row keeps its three cells.
      for (const row of lines.filter((l) => l.startsWith('| <img'))) assert.equal(row.split('|').length, 5, row);
    }
  });

  it('renderComment: links only the HTML report that a run of this repository uploaded', () => {
    // A fork's pull request brings its own report, and the comment is the action's.
    const runsUrl = 'https://ghe.example/acme/app/actions/runs/';
    const bodyFor = (htmlReportUrl: string, name = 'Primary') =>
      renderComment({ ...reportOf([item({ name })]), htmlReportUrl }, { decision: decisionOf([item({ name })]), imgUrl, runsUrl })
        .bodies[0];
    const own = `${runsUrl}12/artifacts/34`;
    assert.ok(bodyFor(own).includes(`<a href="${own}">Open the HTML report</a>`));
    for (const other of [
      'https://evil.example/login',
      'https://github.com/acme/app/actions/runs/12/artifacts/34', // another host than the run's
      'https://ghe.example/acme/other/actions/runs/12/artifacts/34',
      `${runsUrl}../../../../evil/app/actions/runs/1/artifacts/2`,
      `${own}/../../../../../../evil/app`,
      `${own}?x`,
      `x${own}`,
      '',
    ]) {
      assert.doesNotMatch(bodyFor(other), /href|Open the (?:HTML )?report/, other);
    }
    const errors: CaptureError[] = [
      {
        id: 'x',
        key: 'k',
        title: '[t](https://evil.example)',
        name: 'n',
        theme: 'light',
        side: 'head',
        error: '![i](HTTPS://evil.example/i) WWW.evil.example \\[a\\] x@-evil.example e/x#1 e/x/issues/1 e/xGH-1',
      },
    ];
    const { bodies } = renderComment({ ...reportOf([]), errors }, { decision: decisionOf([]), imgUrl });
    assert.match(
      bodies[0],
      /<b>&#91;t&#93;\(https&#58;\/\/evil\.example\) › n .*: !&#91;i&#93;\(HTTPS&#58;\/\/evil\.example\/i\) WWW&#46;evil\.example &#92;&#91;a&#92;&#93; x@\u2060-evil\.example e\/x#\u20601 e\/x\/issues\/\u20601 e\/xGH-\u20601\n/,
    );
  });

  it('renderComment: pending until everything is approved, failure once something is rejected', () => {
    const [light, dark] = [item({}), item({ theme: 'dark', key: 'k2' })];
    const card = item({ id: 'card', title: 'UI/Card', name: 'Default', key: 'k3' });
    const report = reportOf([light, dark, card]);
    let r = render(report);
    assert.deepEqual([r.state, r.description], ['pending', '3 visual change(s) need approval']);
    assert.doesNotMatch(r.bodies[0], /Reviewers/);
    const button = { login: 'ann', entries: [entry(light), entry(dark)] };
    r = render(report, [button]);
    assert.deepEqual([r.state, r.description], ['pending', '1 visual change(s) need approval']);
    r = render(report, [button, { login: 'ben', entries: [entry(card, 'rejected', 'Too *tall*')] }]);
    assert.deepEqual([r.state, r.description], ['failure', '1 visual change(s) rejected']);
    assert.match(r.bodies[0], /### ❌ Changed — rejected\n\n[^]*UI\/Card[^]*issuecomment-1">ben<\/a>: Too \*tall\*\n/);
    // One line per person, a story in two themes counted once.
    assert.match(
      r.bodies[0],
      /\*\*Reviewers\*\*\n\n<img src="https:\/\/avatars\.example\/ann\?s=1&amp;v=4" width="20" height="20" alt=""> <a href="https:\/\/github\.example\/ann">ann<\/a> ✅ 1 approved<br>\n<img [^>]*> <a [^>]*>ben<\/a> ❌ 1 rejected\n\n/,
    );
    // A long message is cut, also in the middle of an emoji.
    r = render(report, [{ login: 'ben', entries: [entry(card, 'rejected', `${'a'.repeat(299)}😀`)] }]);
    assert.ok(r.bodies[0].includes('a'.repeat(299)) && r.bodies[0].isWellFormed());
    r = render(report, [button, { login: 'ben', entries: [entry(card)] }]);
    assert.deepEqual([r.state, r.description], ['success', 'All 3 visual change(s) approved']);
  });

  it('renderComment: says whom a story waits for, and what does not count', () => {
    const [button, card] = [item({}), item({ id: 'card', title: 'UI/Card', name: 'Default', key: 'k3' })];
    const old = { ...entry(button), look: LOOK_B };
    const r = render(
      reportOf([button, card]),
      [
        { login: 'ann', entries: [old] },
        { login: 'cat', entries: [entry(card)] },
      ],
      '* @ann @ben\n[x] @ann',
    );
    assert.match(r.bodies[0], /UI\/Button [^\n]* — changed since it was approved<\/summary>/);
    assert.match(r.bodies[0], /\nIt waits for ann or ben\.\n/);
    assert.match(r.bodies[0], />ann<\/a> ➖ no verdict on how it looks now<br>\n/);
    assert.match(r.bodies[0], />cat<\/a> ➖ does not count\n/);
    assert.match(r.bodies[0], /> ⚠️ Line 2 of CODEOWNERS on the base branch cannot be read: `\[x\] @ann`\n/);
  });
  it('renderComment: many reviews that do not count push none that does out of the comment', () => {
    const button = item({});
    const guests = Array.from({ length: 31 }, (_, n) => ({ login: `guest${n}`, entries: [entry(button)] }));
    const { bodies } = render(reportOf([button]), [...guests, { login: 'ann', entries: [entry(button)] }], '* @ann');
    assert.match(bodies[0], /\*\*Reviewers\*\*\n\n[^\n]*>ann<\/a> ✅ 1 approved<br>\n[^\n]*>guest0</);
    const edited = [...guests.slice(0, 5), { login: 'ann', entries: [entry(button)] }].map((said) => ({ ...said, editor: 'cat' }));
    assert.match(render(reportOf([button]), edited, '* @ann').bodies[0], /A review by ann<\/a> does not count/);
  });

  it('renderComment: a failed capture blocks, whatever is approved', () => {
    const error = (over: Partial<CaptureError> = {}): CaptureError => ({
      key: 'ui-chart--default__light',
      id: 'ui-chart--default',
      title: 'UI/Chart',
      name: 'Default',
      theme: 'light',
      side: 'head',
      error: 'story did not render\n    at render',
      ...over,
    });
    // Nothing else to say: not "no visual changes", which it cannot know.
    let r = render({ ...reportOf([item({ status: 'unchanged', images: undefined })]), errors: [error()] });
    assert.equal(r.state, 'error');
    assert.equal(r.description, '1 screenshot(s) could not be taken');
    assert.match(r.bodies[0], /⚠️ \*\*1\*\* not captured · 1 unchanged · `abcdef1`\n/);
    assert.match(r.bodies[0], /⛔ \*\*1 screenshot could not be taken\*\*/);
    assert.doesNotMatch(r.bodies[0], /ignore-story-names/);
    assert.match(r.bodies[0], /### ⚠️ Not captured\n\n- <b>UI\/Chart › Default · <i>light<\/i><\/b>, on this PR: story did not render\n/);
    assert.doesNotMatch(r.bodies[0], /No visual changes|visual change.* approv/);

    r = render({ ...reportOf([]), errors: [error({ side: 'both' }), error({ side: 'base' })] });
    assert.equal(r.description, '2 screenshot(s) could not be taken');
    assert.match(r.bodies[0], /, on this PR and its base: /);
    assert.match(r.bodies[0], /, on the base: /);
    assert.match(r.bodies[0], /If a story always fails on the base, fix it there first, or skip it with `ignore-story-names`\./);

    // An approval covers changes, not a capture that failed.
    const changed = { ...reportOf([item({})]), errors: [error()] };
    assert.equal(render(changed).description, '1 screenshot(s) could not be taken, 1 visual change(s) need approval');
    r = render(changed, [{ login: 'ann', entries: [entry(item({}))] }]);
    assert.equal(r.state, 'error');
    assert.equal(r.description, '1 screenshot(s) could not be taken');
  });

  it('renderComment: thousands of stories still fit', () => {
    const items = Array.from({ length: 2500 }, (_, i) =>
      item({ id: `c${i}`, title: `Components/Very/Long/Path/Component${i}`, key: `k${i}` }),
    );
    const { bodies } = render(reportOf(items));
    assert.ok(bodies.every((b) => b.length <= 65536));
    assert.equal((bodies.join('\n').match(/<summary>/g) ?? []).length, 2500);
  });
});
