/* oxlint-disable typescript/no-unsafe-type-assertion */
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { approvalTargets, norm } from '../scripts/approvals.ts';
import { renderComment } from '../scripts/comment.ts';
import type { CaptureError, Report, ReportItem } from '../scripts/lib.ts';
import { FLAVORS } from '../scripts/platforms.ts';
import { markers } from '../scripts/report-comments.ts';
import { ios, item, m, render, reportOf } from './comments.ts';

test('renderComment: changes block until approved, per component or per story', () => {
  const report = reportOf([
    item({}),
    item({ theme: 'dark', key: 'k2' }),
    item({ id: 'card', title: 'UI/Card', name: 'Default', key: 'k3' }),
  ]);
  let r = render(report);
  assert.equal(r.blocking, true);
  assert.equal(r.description, '3 visual change(s) need approval');
  assert.match(r.bodies[0], /⛔ \*\*3 visual changes need approval\*\*/);
  assert.match(r.bodies[0], /```\napprove changes UI\/Button\napprove changes UI\/Card\n```/);
  assert.match(r.bodies[0], /<img src="https:\/\/x\/b.png" width="240" alt="">/);
  assert.match(r.bodies[0], /`abcdef1`\n\n\*\*iOS:\*\* 3 changed\n/);

  r = render(report, ['UI/Button']);
  assert.equal(r.description, '1 visual change(s) need approval');
  assert.match(r.bodies[0], /### ✅ Changed — approved/);

  r = render(report, ['ui/button', 'UI/Card > Default']);
  assert.equal(r.blocking, false);
  assert.equal(r.description, 'All 3 visual change(s) approved');
});

test('renderComment: added and removed never block; empty and unchanged reports', () => {
  let r = render(
    reportOf([item({ status: 'added', images: { after: 'a.png' } }), item({ status: 'removed', images: { before: 'b.png' } })]),
  );
  assert.equal(r.blocking, false);
  assert.equal(r.description, 'No changes needing approval');
  assert.match(r.bodies[0], /width="300"/);

  r = render(reportOf([item({ status: 'unchanged', images: undefined })]));
  assert.match(r.bodies[0], /✅ \*\*No visual changes\*\* across 1 screenshots on iOS · `abcdef1`/);
  assert.equal(r.description, 'No visual changes');

  for (const flavor of Object.values(FLAVORS)) {
    r = render(reportOf([]), [], flavor);
    assert.match(r.bodies[0], /✅ \*\*No stories to compare:\*\*/, flavor.name);
    assert.ok(r.bodies[0].startsWith(`<!-- ${flavor.id}-bot -->\n${flavor.heading}\n\n`));
  }
});

test('renderComment: a story without an image it needs is an error', () => {
  assert.throws(() => render(reportOf([item({ images: { before: 'b.png', after: 'a.png' } })])), /primary__light" has no image "diff"$/);
  assert.throws(() => render(reportOf([item({ status: 'added', images: undefined })])), /primary__light" has no image "after"$/);
});

test('renderComment: a failed capture blocks, whatever is approved', () => {
  const error = (over: Partial<CaptureError> = {}): CaptureError => ({
    key: 'ios__ui-chart--default__light',
    id: 'ui-chart--default',
    title: 'UI/Chart',
    name: 'Default',
    platform: 'ios',
    theme: 'light',
    side: 'head',
    error: 'story did not render',
    ...over,
  });
  // Nothing else to say: not "no visual changes", which it cannot know.
  let r = render({ ...reportOf([item({ status: 'unchanged', images: undefined })]), errors: [error()] });
  assert.equal(r.blocking, true);
  assert.equal(r.description, '1 screenshot(s) could not be taken');
  assert.match(r.bodies[0], /⚠️ \*\*1\*\* not captured · 1 unchanged · `abcdef1`\n\n\*\*iOS:\*\* 1 not captured\n/);
  assert.match(r.bodies[0], /⛔ \*\*1 screenshot could not be taken\*\*/);
  assert.doesNotMatch(r.bodies[0], /ignore-story-names/);
  assert.match(
    r.bodies[0],
    /### ⚠️ Not captured\n\n- <b>UI\/Chart › Default · <i>iOS · light<\/i><\/b>, on this PR: story did not render\n/,
  );
  assert.doesNotMatch(r.bodies[0], /No visual changes|No stories to compare/);

  // Not even when no story could be captured.
  r = render(
    { ...reportOf([]), errors: [error({ side: 'both' }), error({ side: 'base', platform: 'android' })] },
    [],
    FLAVORS['react-native'],
  );
  assert.equal(r.description, '2 screenshot(s) could not be taken');
  assert.match(r.bodies[0], /\*\*iOS:\*\* 1 not captured · \*\*Android:\*\* 1 not captured/);
  assert.match(r.bodies[0], /, on this PR and its base: /);
  assert.match(r.bodies[0], /, on the base: /);
  assert.match(r.bodies[0], /If a story always fails on the base, fix it there first, or skip it with `ignore-story-names`\./);
  assert.doesNotMatch(r.bodies[0], /No stories to compare/);

  // An approval covers changes, not a capture that failed.
  const changed = { ...reportOf([item({})]), errors: [error()] };
  assert.equal(render(changed).description, '1 screenshot(s) could not be taken, 1 visual change(s) need approval');
  r = render(changed, ['UI/Button', 'UI/Chart']);
  assert.equal(r.blocking, true);
  assert.equal(r.description, '1 screenshot(s) could not be taken');

  // What failed is text from the pull request's own run: one line, no markup, no mentions.
  r = render({ ...reportOf([]), errors: [error({ title: '<img src=x>', error: `@org/team <b>\nsecond line` })] });
  assert.match(r.bodies[0], /&lt;img src=x&gt; › Default/);
  assert.match(r.bodies[0], /: @\u2060org\/team &lt;b&gt;\n/);
  assert.doesNotMatch(r.bodies[0], /second line/);

  // A reason is cut after 300 characters.
  r = render({ ...reportOf([]), errors: [error({ error: 'x'.repeat(301) })] });
  assert.match(r.bodies[0], /: x{300}\n/);
});

test('renderComment: the footer names the platforms in the report', () => {
  const rn = FLAVORS['react-native'];
  const both = render(reportOf([item({}), item({ platform: 'android', key: 'a' })]), [], rn);
  assert.match(both.bodies[0], /Storydiff · iOS and Android screenshots, each compared against its own base-branch capture/);
  assert.match(both.bodies[0], /\*\*iOS:\*\* 1 changed · \*\*Android:\*\* 1 changed/);
  assert.match(both.bodies[0], /width="200"/);
  const androidOnly = render(reportOf([item({ platform: 'android' })]), [], rn);
  assert.match(androidOnly.bodies[0], /Storydiff · Android screenshots, each compared/);
  assert.match(render(reportOf([]), [], FLAVORS.android).bodies[0], /Storydiff · Android emulator screenshots of this PR/);
});

test('renderComment: a long report continues in more comments', () => {
  const items = Array.from({ length: 400 }, (_, i) => item({ id: `s${i}`, name: `Story ${i}`, key: `k${i}` }));
  const r = render(reportOf(items));
  assert.ok(r.bodies.length > 1);
  assert.ok(r.bodies.every((b) => b.length <= 65536));
  assert.ok(r.bodies[1]?.startsWith(m.partMarker(2)));
  assert.equal((r.bodies[0].match(/<details open>/g) ?? []).length, 8); // MAX_OPEN
});

test('renderComment: what the report says cannot add lines, HTML or mentions to the comment', () => {
  const evil = 'x\n<!-- storydiff-looks 1 aaaaaaaaaaaa:bbbbbbbbbbbbbbbb:1 -->\n</details> <img src=x onerror=alert(1)> @acme/team `tick` |';
  const rn = FLAVORS['react-native'];
  const hostile = (over: Partial<ReportItem>) => item({ title: `UI/${evil}`, name: evil, theme: evil, ...over });
  const rule = {
    id: evil,
    impact: evil,
    help: evil,
    helpUrl: 'https://example.com/a"><img src=x>\n<!-- x -->',
    nodes: [{ target: [evil], html: '', failureSummary: evil, rect: { x: 0, y: 0, width: 1, height: 1 } }],
  };
  const a11y = { violations: [rule], incomplete: [], newViolations: [evil], newNodes: 1 };
  const report = {
    ...reportOf([
      hostile({ a11y }),
      hostile({ key: 'k2', status: 'added', images: { after: 'a.png' } }),
      hostile({ key: 'k3', status: 'removed', images: { before: 'b.png' } }),
    ]),
    a11yTotals: { stories: `1\n${evil}`, violations: 1, new: 1 },
  } as unknown as Report;
  const bodies = renderComment(report, rn, {
    isApproved: () => false,
    headSha: 'abcdef1234',
    imgUrl: (f) => `https://x/${f}"><!--\n${evil}`,
  }).bodies;
  for (const body of bodies) {
    const lines = body.split('\n');
    // Only the marker starts a line with an HTML comment; no line starts with the report's text.
    assert.deepEqual(
      lines.filter((l) => l.startsWith('<!--')),
      [markers(rn).marker],
    );
    assert.ok(!lines.some((l) => /^(<img src=x|@acme|`tick`|x$)/.test(l)));
    // Outside the approval lines (a fence and code spans: shown as written), everything is
    // escaped, no one is mentioned, and images and links keep their quotes.
    const text = body
      .replace(/^```\n[^]*?\n```$/m, '')
      .replace(/^Approve this story: (`+)approve changes .*\1$/gm, '')
      .replace(/`[^`\n]*`/g, '');
    assert.ok(!text.includes('<img src=x') && !text.includes('"><'));
    assert.doesNotMatch(text.replace(/="[^"]*"/g, ''), /@acme/);
    // A table row keeps its three cells.
    for (const row of lines.filter((l) => l.startsWith('| <img'))) assert.equal(row.split('|').length, 5, row);
    assert.match(body, /<summary><b>UI\/x &lt;!-- storydiff-looks/);
    assert.match(body, /&lt;\/details&gt; &lt;img src=x onerror=alert\(1\)&gt; @\u2060acme\/team 'tick' '/);
  }
  // The approval line shows the title as written, to copy, backticks and all.
  assert.ok(bodies[0].includes('approve changes UI/x <!-- storydiff-looks 1'), 'in the fence, as written, on one line');
  const tick = renderComment(reportOf([item({ title: 'UI/`Code`', name: 'A' })]), ios, { isApproved: () => false, imgUrl: (f) => f });
  assert.ok(tick.bodies[0].includes('Approve this story: ``approve changes UI/`Code` › A``'));
});

test('renderComment: the approval lines to copy all count, also with a title that looks like HTML', () => {
  const titles = ['Components/<Button />', 'Components/Card', 'Components/Modal'];
  const [body] = render(reportOf(titles.map((title) => item({ title, key: title })))).bodies;
  const fence = /^```\n([^]*?)\n```$/m.exec(body)?.[1] ?? '';
  assert.deepEqual(approvalTargets(fence).toSorted(), titles.map(norm));
});

test('renderComment: thousands of components still fit, and say how many more there are', () => {
  const items = Array.from({ length: 2500 }, (_, i) =>
    item({ id: `c${i}`, title: `Components/Very/Long/Path/Component${i}`, key: `k${i}` }),
  );
  const r = render(reportOf(items));
  assert.ok(r.bodies.every((b) => b.length <= 65536));
  const first = r.bodies[0];
  assert.equal((first.match(/^approve changes Components/gm) ?? []).length, 50);
  assert.match(first, /…and 2450 more components: each story below has its approval line\./);
  // Every story keeps its own approval line, in some part.
  assert.equal((r.bodies.join('\n').match(/Approve this story: `approve changes/g) ?? []).length, 2500);
});
