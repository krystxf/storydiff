// The commit status that evaluate.ts sets: an error whatever goes wrong, in words that GitHub accepts.

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';

import { BROKEN_REPORTS } from '../../native-core/__tests__/reports.ts';
import type { Report } from '../src/report.ts';
import { entry, item, LOOK_B, pullRequest, reportOf } from './evaluate.ts';

describe('evaluate.ts against the API', () => {
  const { tmp, gh, evaluate, review, last } = pullRequest();

  it('is an error while a story could not be captured, and no approval covers it', async () => {
    const [primary, secondary] = [item({}), item({ name: 'Secondary', key: 'ui-button--secondary__light', look: LOOK_B })];
    const { id, title, name, theme, key } = primary;
    review('maintainer', entry(secondary));
    for (const side of ['head', 'base', 'both'] as const) {
      await evaluate({ ...reportOf([secondary]), errors: [{ id, title, name, theme, key, side, error: 'crashed' }] });
      assert.deepEqual(last(), ['error', '1 screenshot(s) could not be taken'], side);
    }
    // Primary is back, with a look that the review does not name.
    await evaluate(reportOf([primary, secondary]));
    assert.deepEqual(last(), ['pending', '1 visual change(s) need approval']);
  });

  it('says whether it has set the status: the last step of the action then leaves it as it is', async () => {
    const output = path.join(tmp, 'output');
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

  it('a status that GitHub answers with a 404 is not set, and not said to be', async () => {
    const output = path.join(tmp, 'output-404');
    fs.writeFileSync(output, '');
    gh.statusError = 404;
    const res = await evaluate(reportOf([]), { GITHUB_OUTPUT: output }, { ok: false });
    assert.equal(res.code, 1);
    assert.match(res.stderr, /POST .*\/statuses\/abcdef1234 -> 404/);
    assert.doesNotMatch(res.stdout, /status=/);
    assert.equal(fs.readFileSync(output, 'utf8'), '');
  });

  // The other half of the status-set output above.
  it('the last step of the action runs only when the check has set no status', () => {
    const steps = fs.readFileSync(path.join(import.meta.dirname, '../../../action.yml'), 'utf8').split(/^    - name: /m);
    assert.match(
      steps.find((s) => s.includes('id: evaluate'))!,
      /run: node .*\/evaluate\.ts"/,
    );
    const last = steps.filter((s) => s.includes('Storydiff did not finish'));
    assert.equal(last.length, 1);
    assert.match(last[0] ?? '', /if: .* && steps\.evaluate\.outputs\.status-set != 'true'\n/);
  });

  it('sets a status that GitHub accepts, whatever the report says', async () => {
    const report = JSON.stringify(reportOf([item({})]));
    for (const [status, shown] of [
      ['🔴', '"?"'],
      [`${'x'.repeat(38)}🔴`, `"${'x'.repeat(38)}\uFFFD`], // cut in the middle of the emoji
      ['ボタン', '"ボタン"'],
      ['x'.repeat(200), `"${'x'.repeat(39)}`],
    ]) {
      await evaluate(report.replace('"status":"changed"', `"status":"${status}"`), {}, { ok: false });
      const last = gh.statuses.at(-1)!;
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

  describe('a failure after the report is read does not leave a green status', () => {
    const approve = async () => {
      await evaluate(reportOf([item({})]));
      const approval = review('maintainer', entry(item({})));
      await evaluate(reportOf([item({})]));
      assert.equal(gh.statuses.at(-1)!.state, 'success');
      return approval;
    };
    const endsAsError = async (report: Report, reason: RegExp) => {
      const res = await evaluate(report, {}, { ok: false });
      assert.equal(res.code, 1);
      assert.match(res.stderr, reason);
      assert.equal(gh.statuses.at(-1)!.state, 'error');
      assert.match(gh.statuses.at(-1)!.description, reason);
    };

    it('an approval is withdrawn, and GitHub does not answer with the comments', async () => {
      const approval = await approve();
      gh.comments = gh.comments.filter((c) => c !== approval);
      gh.commentsError = 502;
      await endsAsError(reportOf([item({})]), /GET .*\/comments\S* -> 502/);
      gh.commentsError = 0;
      await evaluate(reportOf([item({})]));
      assert.equal(gh.statuses.at(-1)!.state, 'pending', 'the next run decides again');
    });

    it('GitHub answers with something that is not a comment', async () => {
      await approve();
      gh.comment('dev', 'hello', { html_url: undefined });
      await endsAsError(reportOf([item({})]), /GitHub's answer has a comment with a wrong id, body or address/);
    });

    it("GitHub answers with half of a comment's author", async () => {
      await approve();
      Object.assign(gh.comment('dev', 'hello'), { user: { login: 'dev' } }); // no type
      await endsAsError(reportOf([item({})]), /GitHub's answer has a comment whose author has no login, type, picture or profile/);
    });

    for (const pageInfo of [{ hasNextPage: true, endCursor: null }, { hasNextPage: true, endCursor: '' }, { endCursor: 'x' }]) {
      it(`GitHub does not say where the next comments are: ${JSON.stringify(pageInfo)}`, async () => {
        await approve();
        gh.pageInfo = pageInfo;
        await endsAsError(reportOf([item({})]), /GitHub's answer does not say whether there are more comments/);
      });
    }

    it('an image has no address', async () => {
      await approve();
      // A fork names its images: in the log, :: at the start of a line and ##[ anywhere are commands to GitHub.
      const images = { before: 'b.png\n::error::x ##[error]y', after: `a.png\n::error::x${'a'.repeat(300)}`, diff: 'd.png' };
      // Without a look, the screenshot is looked for: the error for a name this long would print it.
      await endsAsError(
        { ...reportOf([item({ images, look: undefined })]), imageUrls: {} },
        /Missing attachment URL: "b\.png\\n::error::x ##\\u005berror\]y"/,
      );
    });
  });

  describe('a report it cannot read: the status is an error, whatever is approved', () => {
    for (const { name, json, message } of BROKEN_REPORTS) {
      it(name, async () => {
        review('maintainer', entry(item({})));
        const res = await evaluate(json, { GITHUB_RUN_ID: '9', GITHUB_SERVER_URL: 'https://ghe.example' }, { ok: false });
        assert.equal(res.code, 1);
        assert.equal(res.stderr, `report.json: ${message}\n`);
        assert.deepEqual(gh.statuses, [
          {
            sha: 'abcdef1234',
            state: 'error',
            context: 'storydiff',
            description: `report.json: ${message}`,
            target_url: 'https://ghe.example/o/r/actions/runs/9',
          },
        ]);
        assert.deepEqual(gh.bodiesBy(), [], 'no report comment');
      });
    }
  });

  it('leaves the status alone for a review of someone who may not set it', async () => {
    gh.permissions = {};
    review('stranger', entry(item({}), 'rejected'));
    await evaluate(reportOf([item({})]), { STORYDIFF_KEEP_STATUS: '1' });
    assert.deepEqual(gh.statuses, []);
    assert.match(gh.bodiesBy()[0] ?? '', />stranger<\/a> ➖ does not count/);
  });
});
