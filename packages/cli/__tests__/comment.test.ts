/* oxlint-disable typescript/no-unsafe-type-assertion */
// What the comment of the report says (comment.ts), for reports and reviews written by hand.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { renderComment } from '../src/comment.ts';
import type { CheckedReport } from '../src/report-check.ts';
import { HEADING } from '../src/report-comments.ts';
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
const render = (report: CheckedReport & { items: Item[] }, said: Said[] = [], codeowners?: string) =>
  renderComment(report, { decision: decisionOf(report.items, said, codeowners), headSha: 'abcdef1234' });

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
    const whole = renderComment(report, {
      // A message is anyone's text as well.
      decision: decisionOf(report.items, [{ login: 'ann', entries: [entry(report.items[0] ?? item({}), 'rejected', evil)] }]),
      headSha: 'abcdef1234',
      latestBuild: { run: 1, attempt: 1, at: 1, commit: evil, review: `--> ${evil}`, url: evil },
      runsUrl: `https://example.com/"><!--\n${evil}`,
    }).body;
    const buildLine = /^<!-- storydiff-report [^<>\n]* -->\n/m;
    assert.match(whole, buildLine);
    const body = whole.replace(buildLine, '').replace(HEADING, '');
    const lines = body.split('\n');
    // Only the marker starts a line with an HTML comment; no line starts with the report's text.
    assert.deepEqual(
      lines.filter((l) => l.startsWith('<!--')),
      ['<!-- storydiff-bot -->'],
    );
    assert.ok(!lines.some((l) => /^(> )?(- )?(<img src=x|@acme|`tick`|x$)/.test(l)));
    // Everything is escaped, no one is mentioned, and images and links keep their quotes.
    const text = body.replace(/`[^`\n]*`/g, '');
    assert.ok(!text.includes('<img src=x') && !text.includes('"><'));
    assert.doesNotMatch(text.replace(/="[^"]*"/g, ''), /@acme/);
    assert.match(body, /<b>UI\/x &lt;!-- storydiff-report/);
    assert.match(body, /&lt;\/details&gt; &lt;img src=x onerror=alert\(1\)&gt; @\u2060acme\/team 'tick' '/);
  });

  it('renderComment: links only the HTML report that a run of this repository uploaded', () => {
    // A fork's pull request brings its own report, and the comment is the action's.
    const runsUrl = 'https://ghe.example/acme/app/actions/runs/';
    const bodyFor = (htmlReportUrl: string, name = 'Primary') =>
      renderComment({ ...reportOf([item({ name })]), htmlReportUrl }, { decision: decisionOf([item({ name })]), runsUrl }).body;
    const own = `${runsUrl}12/artifacts/34`;
    assert.ok(bodyFor(own).includes(`<a href="${own}"><b>Open the report</b></a>`));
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
      assert.doesNotMatch(bodyFor(other), /href|Open the report/, other);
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
    const { body } = renderComment({ ...reportOf([]), errors }, { decision: decisionOf([]) });
    assert.match(
      body,
      /<b>&#91;t&#93;\(https&#58;\/\/evil\.example\) › n.*: !&#91;i&#93;\(HTTPS&#58;\/\/evil\.example\/i\) WWW&#46;evil\.example &#92;&#91;a&#92;&#93; x@\u2060-evil\.example e\/x#\u20601 e\/x\/issues\/\u20601 e\/xGH-\u20601\n/,
    );
  });

  it('renderComment: pending until everything is approved, failure once something is rejected', () => {
    const [light, dark] = [item({}), item({ theme: 'dark', key: 'k2' })];
    const card = item({ id: 'card', title: 'UI/Card', name: 'Default', key: 'k3' });
    const report = reportOf([light, dark, card]);
    let r = render(report);
    // A story in two themes is one story.
    assert.deepEqual([r.state, r.description], ['pending', '2 stories to review']);
    assert.match(
      r.body,
      /> \[!WARNING\]\n> \*\*2 stories to review\.\*\* [^\n]*\n> - <b>UI\/Button › Primary<\/b>\n> - <b>UI\/Card › Default<\/b>\n\n/,
    );
    assert.doesNotMatch(r.body, /avatars|CAUTION|TIP/);
    r = render(report, [{ login: 'ann', entries: [entry(light)] }]);
    assert.equal(r.description, '2 stories to review', 'approved in one theme only');
    const button = { login: 'ann', entries: [entry(light), entry(dark)] };
    r = render(report, [button]);
    assert.deepEqual([r.state, r.description], ['pending', '1 story to review']);
    assert.match(r.body, /> \[!TIP\]\n> \*\*1 story approved\*\*\n\n/);
    r = render(report, [button, { login: 'ben', entries: [entry(card, 'rejected', 'Too *tall*')] }]);
    assert.deepEqual([r.state, r.description], ['failure', '1 story rejected']);
    assert.match(
      r.body,
      /> \[!CAUTION\]\n> \*\*1 story rejected\*\*\n> - <b>UI\/Card › Default<\/b> — <a href="[^"]*issuecomment-1">ben<\/a>: Too \*tall\*\n\n/,
    );
    assert.match(
      r.body,
      /\n<img src="https:\/\/avatars\.example\/ann\?s=1&amp;v=4" width="20" height="20" alt=""> <a href="https:\/\/github\.example\/ann">ann<\/a> ✅ · <img [^>]*> <a [^>]*>ben<\/a> ❌\n/,
    );
    // Rejected in both themes for the same reason: said once.
    r = render(report, [{ login: 'ben', entries: [entry(light, 'rejected', 'No'), entry(dark, 'rejected', 'No')] }]);
    assert.equal(r.body.split('>ben</a>: No').length, 2);
    // A long message is cut, also in the middle of an emoji.
    r = render(report, [{ login: 'ben', entries: [entry(card, 'rejected', `${'a'.repeat(99)}😀`)] }]);
    assert.ok(r.body.includes(`${'a'.repeat(99)}`) && r.body.isWellFormed());
    r = render(report, [button, { login: 'ben', entries: [entry(card)] }]);
    assert.deepEqual([r.state, r.description], ['success', 'All 2 stories approved']);
    assert.match(r.body, /> \*\*All 2 stories approved\*\*\n\n/);
  });

  it('renderComment: says whom a story waits for, and what does not count', () => {
    const [button, card] = [item({}), item({ id: 'card', title: 'UI/Card', name: 'Default', key: 'k3' })];
    const old = { ...entry(button), look: LOOK_B };
    const { body } = render(
      reportOf([button, card]),
      [
        { login: 'ann', entries: [old] },
        { login: 'cat', entries: [entry(card)] },
      ],
      '* @ann @ben\n[x] @ann',
    );
    assert.match(body, /UI\/Button › Primary<\/b> — changed since it was approved — waits for ann or ben\n/);
    assert.match(body, /UI\/Card › Default<\/b> — waits for ann or ben\n/);
    assert.match(body, />ann<\/a> ➖ no verdict on how it looks now · /);
    assert.match(body, />cat<\/a> ➖ does not count\n/);
    assert.match(body, /⚠️ Line 2 of CODEOWNERS on the base branch cannot be read: `\[x\] @ann`\n/);
  });

  it('renderComment: many reviews that do not count push none that does out of the comment', () => {
    const button = item({});
    const guests = Array.from({ length: 31 }, (_, n) => ({ login: `guest${n}`, entries: [entry(button)] }));
    const { body } = render(reportOf([button]), [...guests, { login: 'ann', entries: [entry(button)] }], '* @ann');
    assert.match(body, /\n<img [^>]*> <a [^>]*>ann<\/a> ✅ · <img [^>]*> <a [^>]*>guest0<.* · 22 more\n/);
    const edited = [...guests.slice(0, 5), { login: 'ann', entries: [entry(button)] }].map((said) => ({ ...said, editor: 'cat' }));
    assert.match(render(reportOf([button]), edited, '* @ann').body, /A review by ann<\/a> does not count/);
  });

  it('renderComment: stories that were added or removed are counted, and need no review', () => {
    const added = ['light', 'dark'].map((theme) => item({ theme, key: theme, status: 'added', images: { after: 'a.png' } }));
    const gone = item({ name: 'Old', key: 'old', status: 'removed', images: { before: 'b.png' } });
    const r = render(reportOf([...added, gone]));
    assert.deepEqual([r.state, r.description], ['success', 'Nothing to review']);
    assert.match(r.body, /\n✅ \*\*Nothing to review\*\* · 1 new · 1 removed · `abcdef1`\n/);
    assert.equal(render(reportOf([])).description, 'No visual changes');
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
    assert.equal(r.description, '1 screenshot could not be taken');
    assert.match(r.body, /> \[!CAUTION\]\n> \*\*1 screenshot could not be taken\*\*, so this cannot be approved\./);
    assert.doesNotMatch(r.body, /ignore-story-names/);
    assert.match(r.body, /\n> - <b>UI\/Chart › Default<\/b> · light, on this PR: story did not render\n/);
    assert.doesNotMatch(r.body, /No visual changes|Nothing to review|(?:story|stories) approved/);

    r = render({ ...reportOf([]), errors: [error({ side: 'both' }), error({ side: 'base' })] });
    assert.equal(r.description, '2 screenshots could not be taken');
    assert.match(r.body, /, on this PR and its base: /);
    assert.match(r.body, /, on the base: /);
    assert.match(r.body, /One that always fails on the base can be skipped with `ignore-story-names`\./);

    // An approval covers changes, not a capture that failed.
    const changed = { ...reportOf([item({})]), errors: [error()] };
    assert.equal(render(changed).description, '1 screenshot could not be taken, 1 story to review');
    r = render(changed, [{ login: 'ann', entries: [entry(item({}))] }]);
    assert.equal(r.state, 'error');
    assert.equal(r.description, '1 screenshot could not be taken');
  });

  it('renderComment: names ten stories of each kind, and none when their names are enormous', () => {
    const items = (count: number, name: string) =>
      Array.from({ length: count }, (_, i) => item({ id: `c${i}`, title: `Component${i}`, name, key: `k${i}` }));
    const many = render(reportOf(items(2500, 'Default')));
    assert.equal(many.description, '2500 stories to review');
    assert.match(many.body, /\n> - <b>Component9 › Default<\/b>\n> - …and 2490 more\n\n/);
    const report = reportOf(items(10, '['.repeat(500)));
    const owners = `* ${Array.from({ length: 5 }, (_, n) => `@o${n}`).join(' ')}`;
    const said = Array.from({ length: 5 }, (_, n) => ({
      login: `o${n}`,
      entries: report.items.map((i) => entry(i, 'rejected', '['.repeat(500))),
    }));
    const { body } = render(report, said, owners);
    assert.ok(body.length <= 65536, `${body.length} characters`);
    assert.match(body, /\*\*10 stories rejected\*\*\n> - (?:…and 10 more|<b>)/);
  });
});
