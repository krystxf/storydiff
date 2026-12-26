// evaluate.ts against the API: the commit status, also when the report cannot be read or something
// fails on the way.

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';

import { BROKEN_REPORTS } from '../../cli/__tests__/reports.ts';
import type { Report } from '../scripts/lib.ts';
import { dir, evaluate, gh, item, LOOK_A, LOOK_B, reportOf } from './evaluate-api.ts';

describe('evaluate.ts against the API', () => {
  it('fails on a story that could not be captured, and an approval written meanwhile does not cover it', async () => {
    const primary = item({});
    const secondary = item({ name: 'Secondary', key: 'ios__ui-button--secondary__light', look: LOOK_B });
    const { id, title, name, platform, theme, key } = primary;
    const last = () => [gh.lastStatus.state, gh.lastStatus.description];
    await evaluate(reportOf([primary]));

    // Primary fails: whoever approves the component now sees only Secondary.
    for (const side of ['head', 'base', 'both'] as const) {
      const failing = { ...reportOf([secondary]), errors: [{ id, title, name, platform, theme, key, side, error: 'crashed' }] };
      await evaluate(failing);
      assert.deepEqual(last(), ['failure', '1 screenshot(s) could not be taken, 1 visual change(s) need approval'], side);
      const approval = gh.comment('maintainer', 'approve changes UI/Button');
      await evaluate(failing);
      assert.deepEqual(last(), ['failure', '1 screenshot(s) could not be taken'], side);
      if (side !== 'both') gh.comments = gh.comments.filter((c) => c !== approval);
    }

    // Primary is back with the look of the first report, which that approval did not see.
    await evaluate(reportOf([primary, secondary]));
    assert.deepEqual(last(), ['failure', '1 visual change(s) need approval']);
    assert.match(gh.bodiesBy()[0] ?? '', /UI\/Button › Primary .*its approval is older than these screenshots/);
  });

  it('never lets two stories with one key share an approval', async () => {
    const twins = (look: string) => reportOf([item({ look }), item({ name: 'Secondary', look: LOOK_B })]);
    await evaluate(reportOf([item({ look: LOOK_B })]));
    gh.comment('maintainer', 'approve changes UI/Button');
    await evaluate(reportOf([item({ look: LOOK_B })]));
    assert.equal(gh.lastStatus.state, 'success');
    // Primary has a look that nobody approved, under the key of the look that is approved.
    const res = await evaluate(twins(LOOK_A), {}, { ok: false });
    assert.equal(res.code, 1);
    assert.equal(gh.lastStatus.state, 'error');
    assert.match(gh.lastStatus.description, /^report\.json: items\[1\]\.key is /);
  });

  it('says whether it has set the status: the last step of the action then leaves it as it is', async () => {
    const output = path.join(dir, 'output');
    const says = async (report: Report | string) => {
      fs.rmSync(output, { force: true });
      await evaluate(report, { GITHUB_OUTPUT: output }, { ok: false });
      return fs.existsSync(output) ? fs.readFileSync(output, 'utf8') : '';
    };
    assert.equal(await says(reportOf([item({})])), 'status-set=true\n');
    assert.equal(await says('{}'), 'status-set=true\n', 'an error status too');
    gh.statusError = 502;
    assert.equal(await says(reportOf([item({})])), '');
  });

  // The other half of the status-set output above.
  for (const action of ['ios', 'android', 'react-native']) {
    it(`the last step of the ${action} action runs only when the check has set no status`, () => {
      const file = path.join(import.meta.dirname, '../../../actions', action, 'action.yml');
      const steps = fs.readFileSync(file, 'utf8').split(/^    - name: /m);
      assert.match(steps.find((s) => s.includes('id: evaluate')) ?? '', /run: node .*\/evaluate\.ts"/);
      const last = steps.filter((s) => s.includes('Storydiff did not finish'));
      assert.equal(last.length, 1);
      assert.match(last[0] ?? '', /if: .* && steps\.evaluate\.outputs\.status-set != 'true'\n/);
    });
  }

  it('sets a status that GitHub accepts, whatever the report says', async () => {
    const report = JSON.stringify(reportOf([item({})]));
    for (const [status, shown] of [
      ['🔴', '"?"'],
      [`${'x'.repeat(38)}🔴`, `"${'x'.repeat(38)}\uFFFD`], // cut in the middle of the emoji
      ['ボタン', '"ボタン"'],
      ['x'.repeat(200), `"${'x'.repeat(39)}`],
    ]) {
      await evaluate(report.replace('"status":"changed"', `"status":"${status}"`), {}, { ok: false });
      const last = gh.lastStatus;
      assert.equal(last.state, 'error');
      assert.equal(last.description, `report.json: items[0].status is ${shown}, expected one of changed, added, removed, unchanged`);
    }
    assert.equal(gh.statuses.length, 4);
  });

  it('cuts a long reason to the 140 characters that GitHub accepts', async () => {
    const before = `${'b'.repeat(200)}.png`;
    const report = { ...reportOf([item({ images: { before, after: 'a.png', diff: 'd.png' } })]), imageUrls: {} };
    await evaluate(report, {}, { ok: false });
    assert.deepEqual(
      gh.statuses.map((s) => s.description),
      [`Missing attachment URL: "${before}`.slice(0, 140)],
    );
  });

  it('decides as usual beside a comment without a body, whose author deleted the account', async () => {
    gh.comment('ghost', '', { user: null, body: null });
    await evaluate(reportOf([item({})]));
    assert.equal(gh.lastStatus.description, '1 visual change(s) need approval');
    gh.comment('maintainer', 'approve changes UI/Button');
    await evaluate(reportOf([item({})]));
    assert.equal(gh.lastStatus.state, 'success');
  });

  describe('a failure after the report is read does not leave a green status', () => {
    const approve = async () => {
      await evaluate(reportOf([item({})]));
      const approval = gh.comment('maintainer', 'approve changes UI/Button');
      await evaluate(reportOf([item({})]));
      assert.equal(gh.lastStatus.state, 'success');
      return approval;
    };
    const endsAsError = async (report: Report | string, reason: RegExp) => {
      const res = await evaluate(report, {}, { ok: false });
      assert.equal(res.code, 1);
      assert.match(res.stderr, reason);
      assert.equal(gh.lastStatus.state, 'error');
      assert.match(gh.lastStatus.description, reason);
    };

    it('GitHub answers with a comment that does not say when it was written', async () => {
      await approve();
      gh.comment('dev', 'hello', { updated_at: undefined });
      await endsAsError(reportOf([item({})]), /GET .*\/comments\S*: the answer cannot be read: /);
    });

    it('an approval is withdrawn, and GitHub does not answer with the comments', async () => {
      const approval = await approve();
      gh.comments = gh.comments.filter((c) => c !== approval);
      gh.commentsError = 502;
      await endsAsError(reportOf([item({})]), /GET .*\/comments\S* -> 502/);
      gh.commentsError = 0;
      await evaluate(reportOf([item({})]));
      assert.equal(gh.lastStatus.state, 'failure', 'the next run decides again');
    });

    it('an image has no address', async () => {
      await approve();
      // A fork names its images: in the log, :: at the start of a line and ##[ anywhere are commands to GitHub.
      const images = { before: 'b.png\n::error::x ##[error]y', after: 'a.png', diff: 'd.png' };
      await endsAsError(
        { ...reportOf([item({ images })]), imageUrls: {} },
        /Missing attachment URL: "b\.png\\n::error::x ##\\u005berror\]y"/,
      );
    });

    it('the accessibility results cannot be read', async () => {
      const rule = { id: 'r', impact: null, help: 'h', helpUrl: 'u', nodes: [] };
      for (const violations of [[{}], [{ ...rule, allTargets: 'x' }], [{ ...rule, allTargets: [1] }]]) {
        await approve();
        const a11y = JSON.stringify({ violations, newViolations: [], newNodes: 0 });
        const report = JSON.stringify(reportOf([item({})])).replace('"look":', `"a11y":${a11y},"look":`);
        await endsAsError(report, /report\.json: the accessibility results of "ios__ui-button--primary__light" cannot be read/);
      }
    });
  });

  describe('a report it cannot read: the status is an error, whatever is approved', () => {
    for (const { name, json, message } of BROKEN_REPORTS) {
      it(name, async () => {
        gh.comment('maintainer', 'approve changes UI/Button');
        const res = await evaluate(json, { GITHUB_RUN_ID: '9', GITHUB_SERVER_URL: 'https://ghe.example' }, { ok: false });
        assert.equal(res.code, 1);
        assert.equal(res.stderr, `report.json: ${message}\n`);
        assert.deepEqual(gh.statuses, [
          {
            sha: 'abcdef1234',
            state: 'error',
            context: 'storydiff-ios',
            description: `report.json: ${message}`,
            target_url: 'https://ghe.example/o/r/actions/runs/9',
          },
        ]);
        assert.deepEqual(gh.bodiesBy(), [], 'no report comment');
      });
    }
  });
});
