/* oxlint-disable typescript/no-unsafe-type-assertion */
// Checks what the web action left behind after running on the React fixture in a pull request:
// the report, the uploaded images, the HTML report artifact, the sticky comment and the status.
// Run by .github/workflows/self-test.yml after `uses: ./`.
//
// Env: GITHUB_TOKEN, GITHUB_REPOSITORY, PR_NUMBER, HEAD_SHA, GITHUB_RUN_ID
//      STORYDIFF_SELF_TEST_UPLOADS=stub when gh-stub.sh stood in for the image uploads (no
//      attachment token): the images then have its placeholder addresses, not GitHub's.
//   node verify.ts            -> verify
//   node verify.ts --cleanup  -> remove the test's comment, so real PRs are not asked to approve it

import assert from 'node:assert/strict';
import fs from 'node:fs';

import { readLatestBuild } from '../../src/latest-build.ts';
import type { Report } from '../../src/report.ts';
import type { ReviewData } from '../../src/review-data.ts';
import { type Artifact, newestArtifact } from './newest-artifact.ts';

const { GITHUB_TOKEN: token, GITHUB_REPOSITORY: repo, PR_NUMBER: pr, HEAD_SHA: sha, GITHUB_RUN_ID: runId } = process.env;
if (!token || !repo || !pr || !sha || !runId)
  throw new Error('Missing GITHUB_TOKEN / GITHUB_REPOSITORY / PR_NUMBER / HEAD_SHA / GITHUB_RUN_ID');

async function gh<T>(method: string, url: string): Promise<T> {
  const res = await fetch(`https://api.github.com/repos/${repo}/${url}`, {
    method,
    headers: { authorization: `Bearer ${token}`, accept: 'application/vnd.github+json', 'user-agent': 'storydiff-self-test' },
  });
  if (!res.ok) throw new Error(`${method} ${url} -> ${res.status} ${await res.text()}`);
  return (res.status === 204 ? undefined : await res.json()) as T;
}
type Comment = {
  id: number;
  body: string;
};
const comments = await gh<Comment[]>('GET', `issues/${pr}/comments?per_page=100`);
const reportComments = comments.filter((c) => c.body.startsWith('<!-- storydiff-bot'));

if (process.argv.includes('--cleanup')) {
  for (const c of reportComments) await gh('DELETE', `issues/comments/${c.id}`);
  console.log(`removed ${reportComments.length} report comment(s)`);
  process.exit(0);
}

let failed = 0;
async function check(name: string, fn: () => void | Promise<void>): Promise<void> {
  try {
    await fn();
    console.log(`✔ ${name}`);
  } catch (err) {
    failed++;
    console.log(`✖ ${name}\n  ${(err as Error).message.replace(/\n/g, '\n  ')}`);
    console.log(`::error title=Action self-test::${name}`);
  }
}

const report = JSON.parse(fs.readFileSync('.storydiff/out/report.json', 'utf8')) as Report;

await check('the report has the restyled button and nothing else', () => {
  assert.deepEqual(report.totals, { changed: 2, added: 0, removed: 0, unchanged: 4 });
  const changed = report.items
    .filter((i) => i.status === 'changed')
    .map((i) => `${i.title} › ${i.name} [${i.theme}]`)
    .sort();
  assert.deepEqual(changed, ['UI/Button › Primary [dark]', 'UI/Button › Primary [light]']);
});

const isStubbed = process.env.STORYDIFF_SELF_TEST_UPLOADS === 'stub';
await check(isStubbed ? 'every image went through the stand-in upload' : 'every image was uploaded as a GitHub attachment', () => {
  const files = report.items.flatMap((i) => Object.values(i.images ?? {}));
  assert.equal(files.length, 6); // 2 changed × (before, after, diff)
  const hosted = isStubbed ? /^https:\/\/storydiff\.invalid\/self-test\// : /^https:\/\/github\.com\/user-attachments\/assets\//;
  for (const f of files) assert.match(report.imageUrls?.[f] ?? '', hosted, f);
});

await check('the HTML report was uploaded as an unzipped artifact', async () => {
  const name = 'storydiff-report.html';
  // The current attempt's: after a re-run, the run also holds the earlier attempts' reports.
  const { run_started_at } = await gh<{ run_started_at: string }>('GET', `actions/runs/${runId}`);
  const { artifacts } = await gh<{ artifacts: Artifact[] }>('GET', `actions/runs/${runId}/artifacts?name=${name}&per_page=100`);
  const html = newestArtifact(artifacts, name, run_started_at);
  const listed = artifacts.map((a) => `${a.id} (${a.created_at})`).join(', ') || 'none';
  assert.ok(html, `no ${name} since ${run_started_at}: ${listed}`);
  assert.equal(report.htmlReportUrl, `https://github.com/${repo}/actions/runs/${runId}/artifacts/${html.id}`);
});

await check('the HTML report can be reviewed in: it knows the pull request, its comment and what is decided', () => {
  const html = fs.readFileSync('.storydiff/out/storydiff-report.html', 'utf8');
  const slot = /<script type="application\/json" id="review-data">([^<]+)<\/script>/.exec(html)?.[1];
  assert.ok(slot, 'the page has no review data');
  const { commentId, decision } = JSON.parse(slot) as ReviewData;
  assert.deepEqual([commentId, decision.status], [reportComments[0]?.id, 'pending']);
});

await check('the report for approval checks was saved', async () => {
  const { artifacts } = await gh<{ artifacts: { name: string }[] }>('GET', `actions/runs/${runId}/artifacts`);
  assert.ok(artifacts.some((a) => a.name === `storydiff-report-${pr}-${sha}`));
});

await check('one sticky comment asks for approval and links the HTML report', () => {
  assert.equal(reportComments.length, 1);
  const body = reportComments[0]?.body ?? '';
  assert.match(body, /🔴 \*\*2\*\* changed · 4 unchanged/);
  assert.match(body, /\*\*2 visual changes need approval\*\*/);
  assert.ok(body.includes(`<a href="${report.htmlReportUrl}">Open the report</a>, decide there`));
  const [server, repository] = ['https://github.com', repo];
  assert.equal(readLatestBuild(body, { server, repository })?.url, report.htmlReportUrl);
  for (const url of Object.values(report.imageUrls ?? {})) assert.ok(body.includes(url), `${url} is not in the comment`);
});

await check('the temporary upload comments were removed', () => {
  assert.deepEqual(
    comments.filter((c) => c.body.includes('Uploading storydiff images')).map((c) => c.id),
    [],
  );
});

await check('the storydiff status keeps the commit waiting for a review', async () => {
  const statuses = await gh<{ context: string; state: string; description: string; target_url: string }[]>(
    'GET',
    `commits/${sha}/statuses?per_page=100`,
  );
  const latest = statuses.find((s) => s.context === 'storydiff'); // newest first
  assert.ok(latest, 'no storydiff status');
  assert.equal(latest.state, 'pending');
  assert.equal(latest.description, '2 visual change(s) need approval');
  assert.match(latest.target_url, /#issuecomment-\d+$/);
});

process.exit(failed ? 1 : 0);
