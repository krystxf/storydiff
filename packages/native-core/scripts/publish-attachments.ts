// Upload screenshots in batches, retain their hosted URLs in the report, then
// remove temporary upload comments after the sticky report references the assets. Attachments live independently of Git.
//
// CLI:  node publish-attachments.ts [--cleanup]
// Env:  STORYDIFF_FLAVOR, GITHUB_REPOSITORY, PR_NUMBER, GH_TOKEN (the attachment token)  (required)
//       REPORT (default .<flavor id>/out/report.json), STATUS_TOKEN, HEAD_SHA

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

import { messageOf, outputOf } from './errors.ts';
import { currentFlavor } from './platforms.ts';
import { isRecord, parseReport } from './report-check.ts';
import { setProgress } from './status.ts';

const flavor = currentFlavor();

const repo = process.env.GITHUB_REPOSITORY;
const pr = process.env.PR_NUMBER;
if (!repo || !pr) throw new Error('Missing GITHUB_REPOSITORY / PR_NUMBER');
const reportPath = process.env.REPORT || `.${flavor.id}/out/report.json`;
const cli = (args: string[]) => execFileSync('gh', args, { encoding: 'utf8', maxBuffer: 8 * 1024 * 1024 });
if (!cli(['pr', 'comment', '--help']).includes('--attach')) {
  throw new Error('GitHub CLI with gh pr comment --attach support is required; upgrade gh.');
}
const commentsPath = path.join(path.dirname(reportPath), 'upload-comments.json');
/** The comment's text. Anything else GitHub sends, such as an error page, is shown without the token, should it repeat the request. */
function textOfComment(id: string, answer: string): string {
  let comment: unknown;
  try {
    comment = JSON.parse(answer);
  } catch {} // shown below
  if (isRecord(comment) && typeof comment.body === 'string') return comment.body;
  const shown = JSON.stringify(answer.replaceAll(token, '***').slice(0, 200));
  throw new Error(`GitHub's answer for the upload comment ${id} is not a comment: ${shown}`);
}
// GitHub can answer 404 for a comment it created a moment ago, so ask again: up to 5 times over 10
// seconds. A comment that is returned already has its image URLs, so only a 404 is worth another try.
async function readUploadComment(id: string): Promise<string> {
  for (let tries = 1; ; tries++) {
    try {
      return textOfComment(id, cli(['api', `repos/${repo}/issues/comments/${id}`]));
    } catch (err) {
      if (!outputOf(err, 'stderr').includes('HTTP 404')) throw err;
      if (tries === 5) throw new Error(`GitHub did not return the upload comment ${id} after ${tries} tries`, { cause: err });
      console.error(`Upload comment ${id} is not there yet, reading it again`);
      await new Promise((resolve) => setTimeout(resolve, tries * 1000));
    }
  }
}
if (process.argv.includes('--cleanup')) {
  // Also runs after a failed or cancelled job, so the upload step may never have started.
  if (!fs.existsSync(commentsPath)) process.exit(0);
  const ids: unknown = JSON.parse(fs.readFileSync(commentsPath, 'utf8'));
  if (!Array.isArray(ids) || !ids.every((id: unknown) => typeof id === 'string')) {
    throw new Error(`${commentsPath} is not a list of comment ids`);
  }
  let failed = 0;
  for (const id of ids) {
    try {
      cli(['api', '--method', 'DELETE', `repos/${repo}/issues/comments/${id}`]);
    } catch (err) {
      failed++;
      console.error(`Cannot delete upload comment ${id}: ${messageOf(err)}`);
    }
  }
  process.exit(failed ? 1 : 0);
}
const report = parseReport(fs.readFileSync(reportPath, 'utf8'));
const files = [...new Set(report.items.flatMap((i) => Object.values(i.images || {})))];
const token = process.env.GH_TOKEN || process.env.GITHUB_TOKEN || '';
if (!token || /^(ghs_|ghr_)/.test(token)) {
  throw new Error(
    'Set attachment-token to a user PAT or OAuth token with repository push access; Actions GITHUB_TOKEN cannot upload attachments.',
  );
}
const commentIds: string[] = [];
fs.writeFileSync(commentsPath, '[]');
const imageUrls: Record<string, string> = {};
const batchCount = Math.ceil(files.length / 50);
for (let start = 0; start < files.length; start += 50) {
  const batch = files.slice(start, start + 50);
  const progress = `batch ${start / 50 + 1}/${batchCount} (images ${start + 1}–${start + batch.length} of ${files.length})`;
  await setProgress('pending', `Uploading images: ${progress}`);
  const localFiles = batch.map((file) => path.resolve(path.dirname(reportPath), file));
  for (const file of localFiles) {
    if (fs.statSync(file).size > 10 * 1024 * 1024) throw new Error(`Image exceeds GitHub attachment limit: ${file}`);
  }
  const bodyFile = path.join(path.dirname(reportPath), 'attachments.md');
  // Collapse the images so the temporary upload comment stays compact in the PR timeline.
  fs.writeFileSync(
    bodyFile,
    `<details><summary>Uploading ${flavor.id} images · ${progress}…</summary>\n\n` +
      localFiles.map((file, i) => `![storydiff-${i}](${file})`).join('\n') +
      '\n\n</details>',
  );
  let url: string;
  try {
    url = cli(['pr', 'comment', pr, '--repo', repo, '--body-file', bodyFile, ...localFiles.flatMap((file) => ['--attach', file])]).trim();
  } catch (err) {
    // gh can create the comment and still exit non-zero when one attachment fails.
    // Record that comment so cleanup can remove it.
    const failedId = outputOf(err, 'stdout').match(/#issuecomment-(\d+)/)?.[1];
    if (failedId) fs.writeFileSync(commentsPath, JSON.stringify([...commentIds, failedId]));
    throw err;
  }
  const id = url.match(/#issuecomment-(\d+)$/)?.[1];
  if (!id) throw new Error(`Cannot identify upload comment: ${url}`);
  commentIds.push(id);
  fs.writeFileSync(commentsPath, JSON.stringify(commentIds));
  const body = await readUploadComment(id);
  for (let i = 0; i < batch.length; i++) {
    const uploaded = body.match(new RegExp(`!\\[storydiff-${i}\\]\\((https://[^\\s)]+)\\)`))?.[1];
    if (!uploaded) throw new Error(`Missing attachment URL for ${batch[i]}`);
    imageUrls[batch[i]] = uploaded;
  }
  // Keep uploads referenced until the sticky report has been published.
  fs.writeFileSync(reportPath, JSON.stringify({ ...report, imageUrls }, null, 2));
}
fs.writeFileSync(reportPath, JSON.stringify({ ...report, imageUrls }, null, 2));
await setProgress('pending', 'Posting report…');
