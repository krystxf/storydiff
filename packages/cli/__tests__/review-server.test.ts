/* oxlint-disable typescript/no-unsafe-assignment, typescript/no-unsafe-type-assertion */
// The command behind `storydiff --review`, without a browser to decide in: its server refusing requests
// without its token or from another host, --timeout, --port, SIGTERM and Ctrl+C, and an approvals file
// that it cannot read. The API on its own is review-api.test.ts.
//
//   pnpm --filter storydiff-cli test
//   (needs Chromium: cd packages/cli && pnpm exec playwright install chromium)

import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';

import { ok, tempDir } from './helpers.ts';
import { reviewCli } from './review-session.ts';

const tmp = tempDir('storydiff-review-server-');

const post = (url: string, route: string, headers: Record<string, string>, body: unknown = {}): Promise<{ status: number; body: string }> =>
  new Promise((resolve, reject) => {
    const u = new URL(route, url);
    const req = http.request(
      { host: '127.0.0.1', port: u.port, path: u.pathname, method: 'POST', headers: { 'content-type': 'application/json', ...headers } },
      (res) => {
        let data = '';
        res.on('data', (c: Buffer) => (data += c));
        res.on('end', () => resolve({ status: res.statusCode ?? 0, body: data }));
      },
    );
    req.on('error', reject);
    req.end(JSON.stringify(body));
  });

describe('storydiff --review', () => {
  const { app, sync, start, approvalsFile, setUp, tearDown } = reviewCli(tmp);

  before(setUp);
  after(tearDown);

  it('refuses requests without the token or from another host', async () => {
    ok(sync('--clear-approvals'));
    const cli = await start('--review');
    const url = cli.url;
    const html = await (await fetch(url)).text();
    const token = html.match(/"review":\{"api":"\/api","token":"([0-9a-f]+)"\}/)?.[1];
    assert.ok(token);
    // Served from memory only: the report on disk is a plain one, with no token in it.
    const disk = fs.readFileSync(path.join(cli.outDir, 'storydiff-report.html'), 'utf8');
    assert.equal(disk.includes(token), false, 'no token on disk');
    assert.equal(disk.includes('"review":'), false, 'not a review page');
    // The servers of the live stories stop with the review: opened later, the file must not ask them.
    assert.match(html, /"live":\{"head":"http:/);
    assert.equal(disk.includes('"live":'), false, 'no address of a server that will be gone');
    assert.doesNotMatch(disk, /http:\/\/127\.0\.0\.1/);
    assert.ok(disk.includes('id="report-data"'), 'still the report');
    const changed = (
      JSON.parse(html.match(/<script type="application\/json" id="report-data">(.*?)<\/script>/s)?.[1] ?? '') as {
        items: { title: string; name: string; look?: string }[];
      }
    ).items.filter((i) => i.look);
    const [first] = changed;
    const looks = changed.filter((i) => i.title === first?.title && i.name === first.name).map((i) => i.look);
    assert.equal(looks.length, 2, 'the first story to review, in both themes');
    const decide = { looks, decision: 'approved' };
    assert.equal((await post(url, '/api/approve-all', {})).status, 403);
    assert.equal((await post(url, '/api/submit', {})).status, 403);
    assert.equal((await post(url, '/api/submit', { 'x-storydiff-token': token, host: 'evil.example' })).status, 403);
    assert.equal((await post(url, '/api/decide', {}, decide)).status, 403);
    assert.equal((await post(url, '/api/decide', { 'x-storydiff-token': 'wrong' }, decide)).status, 403);
    assert.equal((await post(url, '/api/decide', { 'x-storydiff-token': token, host: 'evil.example' }, decide)).status, 403);
    assert.equal((await post(url, '/api/decide', { 'x-storydiff-token': token, origin: 'http://evil.example' }, decide)).status, 403);
    assert.equal((await post(url, '/api/decide', { 'x-storydiff-token': token }, { looks: ['nope'], decision: 'approved' })).status, 400);
    assert.equal((await post(url, '/api/decide', { 'x-storydiff-token': token }, { looks, decision: 'maybe' })).status, 400);
    assert.equal(
      (await post(url, '/api/decide', { 'x-storydiff-token': token }, { looks: [...looks, 'nope'], decision: 'approved' })).status,
      400,
      'all or nothing',
    );
    assert.equal((await post(url, '/api/decide', { 'x-storydiff-token': token }, { looks: [], decision: 'approved' })).status, 400);
    assert.equal((await post(url, '/api/decide', { 'x-storydiff-token': token }, { looks: looks[0], decision: 'approved' })).status, 400);
    assert.equal((await post(url, '/api/reject', { 'x-storydiff-token': token })).status, 404);
    const foreign = await new Promise<number>((resolve, reject) => {
      http
        .get({ host: '127.0.0.1', port: new URL(url).port, path: '/api/state', headers: { host: 'evil.example' } }, (res) =>
          resolve(res.statusCode ?? 0),
        )
        .on('error', reject);
    });
    assert.equal(foreign, 403);
    const state = (await (await fetch(`${url}api/state`)).json()) as {
      approved: string[];
      rejected: object;
      total: number;
      remaining: number;
    };
    assert.deepEqual([state.approved.length, state.rejected, state.total, state.remaining], [0, {}, 9, 9]);
    assert.equal(cli.running(), true);

    // With the token a decision goes through, and a reason is capped at 2000 characters.
    const good = await post(url, '/api/decide', { 'x-storydiff-token': token }, { looks, decision: 'rejected', reason: 'x'.repeat(5000) });
    assert.equal(good.status, 200);
    assert.equal(Object.values((JSON.parse(good.body) as { rejected: Record<string, string> }).rejected)[0]?.length, 2000);
    cli.child.kill('SIGTERM');
    assert.equal(await cli.exited, 1);
    assert.match(cli.err(), /Review not finished: 1 of 5 stories decided \(0 approved, 1 rejected, 4 not reviewed\)/);
    assert.match(cli.err(), /Rejected:\n {2}✗ .* \([\w, ]+\)\n {6}x{100}/, 'lists the rejections made so far');
    assert.match(cli.err(), /Not reviewed:\n {2}\? /);
  });

  it('gives up with exit 1 after --timeout, saying how far it got', async () => {
    const cli = await start('--review', '--timeout', '0.02');
    assert.equal(await cli.exited, 1);
    assert.match(cli.err(), /Review not finished after 0\.02 minutes: 0 of 5 stories decided \(0 approved, 0 rejected, 5 not reviewed\)/);
  });

  it('waits as long as it takes with --timeout 0', async () => {
    const cli = await start('--review', '--timeout', '0');
    await new Promise((r) => setTimeout(r, 300));
    assert.equal(cli.running(), true);
    cli.child.kill('SIGTERM');
    assert.equal(await cli.exited, 1);
    assert.match(cli.err(), /Review not finished: 0 of 5/);
  });

  it('exits 1 on SIGTERM', async () => {
    const cli = await start('--review');
    cli.child.kill('SIGTERM');
    assert.equal(await cli.exited, 1);
    assert.match(cli.err(), /Review not finished: 0 of 5 stories decided \(0 approved, 0 rejected, 5 not reviewed\)/);
  });

  it('exits 1 before it builds anything when the --port asked for is taken or not a port', async () => {
    const taken = http.createServer();
    await new Promise<void>((resolve) => taken.listen(0, '127.0.0.1', resolve));
    const port = (taken.address() as { port: number }).port;
    try {
      const r = sync('--review', '--port', String(port));
      assert.equal(r.status, 1);
      assert.match(r.stderr, new RegExp(`storydiff: port ${port} is in use: pass another --port, or leave it out to take a free one\\.`));
      assert.doesNotMatch(r.stdout, /Building Storybook/, 'said before the build and the screenshots, which take minutes');
    } finally {
      await new Promise((resolve) => taken.close(resolve));
    }
  });

  it('exits 1 for an approvals file of another version, before building anything, and leaves it as it is', () => {
    const content = '{"version":2,"approved":{}}';
    fs.mkdirSync(path.dirname(approvalsFile()), { recursive: true });
    fs.writeFileSync(approvalsFile(), content);
    const r = sync('--review');
    assert.equal(r.status, 1);
    assert.match(r.stderr, /storydiff: Cannot keep approvals: .* is not an approvals file this version of storydiff can read\./);
    assert.ok(r.stderr.includes(approvalsFile()));
    assert.equal(r.stdout, '');
    assert.equal(fs.readFileSync(approvalsFile(), 'utf8'), content);
    ok(sync('--clear-approvals'));
    assert.equal(fs.existsSync(approvalsFile()), false);
  });

  it('exits 1, without a stack, for an approvals file that turns unreadable during the build, and leaves it as it is', () => {
    const content = '{"version":2,"approved":{}}';
    const build = path.join(app, 'build.ts');
    const source = fs.readFileSync(build, 'utf8');
    fs.appendFileSync(build, `\nfs.writeFileSync(${JSON.stringify(approvalsFile())}, ${JSON.stringify(content)});\n`);
    try {
      const r = sync('--review');
      assert.equal(r.status, 1);
      assert.match(r.stdout, /Comparing/, 'it could still be read before the build');
      assert.match(r.stderr, /storydiff: Cannot keep approvals: .* is not an approvals file this version of storydiff can read\./);
      assert.doesNotMatch(r.stderr, /\n +at /);
      assert.equal(fs.readFileSync(approvalsFile(), 'utf8'), content);
    } finally {
      fs.writeFileSync(build, source);
      ok(sync('--clear-approvals'));
    }
  });

  it('exits 1 for a --port that is not one, before building anything', () => {
    for (const port of ['70000', '80.5']) {
      const r = sync('--review', '--port', port);
      assert.equal(r.status, 1);
      assert.equal(r.stderr.trim(), `storydiff: --port ${port} is not a port: pass a whole number from 1 to 65535.`);
      assert.doesNotMatch(r.stdout, /Building Storybook/);
    }
  });

  it('exits 1 on Ctrl+C, and prints the result once when more signals come while it stops', async () => {
    const cli = await start('--review', '--json');
    cli.child.kill('SIGINT');
    await new Promise((r) => setTimeout(r, 30)); // within the time it takes to close the server
    cli.child.kill('SIGINT');
    cli.child.kill('SIGTERM');
    assert.equal(await cli.exited, 1);
    assert.equal((cli.err().match(/Review not finished/g) ?? []).length, 1, cli.err());
    assert.equal((cli.err().match(/^Not reviewed:$/gm) ?? []).length, 1);
    assert.equal(cli.out().trim().split('\n').length, 1, 'one JSON result');
    const json: { review: { result: string } } = JSON.parse(cli.out());
    assert.equal(json.review.result, 'incomplete');
  });
});
