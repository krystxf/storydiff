// Upload screenshots in batches, retain their hosted URLs in the report, then
// remove temporary upload comments after the sticky report references the assets. Attachments live independently of Git.
//
// CLI:  node publish-attachments.ts [--cleanup]
// Env:  GITHUB_REPOSITORY, PR_NUMBER, GH_TOKEN (the attachment token)  (required)
//       STORYDIFF_FLAVOR (required in the native actions)
//       REPORT (default .<status context>/out/report.json), STATUS_TOKEN, HEAD_SHA

import path from 'node:path';

import * as Effect from 'effect/Effect';
import { FileSystem } from 'effect/FileSystem';

import { isRecord, parseReport } from './report-check.ts';
import { attempt, Failure, output, runMain } from './runtime.ts';
import { setProgress, statusContext } from './status.ts';

const context = statusContext();
const token = process.env.GH_TOKEN || process.env.GITHUB_TOKEN || '';
const parseJson = (json: string) => attempt((): unknown => JSON.parse(json));

const cli = (...args: string[]) => output('gh', args);

/** The comment's text. Anything else GitHub sends, such as an error page, is shown without the token, should it repeat the request. */
const textOfComment = Effect.fnUntraced(function* (id: string, answer: string) {
  const comment = yield* parseJson(answer).pipe(Effect.orElseSucceed(() => undefined));
  if (isRecord(comment) && typeof comment.body === 'string') return comment.body;
  const shown = JSON.stringify(answer.replaceAll(token, '***').slice(0, 200));
  return yield* new Failure({ message: `GitHub's answer for the upload comment ${id} is not a comment: ${shown}` });
});

// GitHub can answer 404 for a comment it created a moment ago, so ask again: up to 5 times over 10
// seconds. A comment that is returned already has its image URLs, so only a 404 is worth another try.
const readUploadComment = Effect.fnUntraced(function* (repo: string, id: string) {
  for (let tries = 1; ; tries++) {
    const answer = yield* cli('api', `repos/${repo}/issues/comments/${id}`).pipe(
      Effect.catchIf(
        ({ stderr }) => stderr.includes('HTTP 404'),
        () => Effect.undefined,
      ),
    );
    if (answer !== undefined) return yield* textOfComment(id, answer);
    if (tries === 5) return yield* new Failure({ message: `GitHub did not return the upload comment ${id} after ${tries} tries` });
    console.error(`Upload comment ${id} is not there yet, reading it again`);
    yield* Effect.sleep(tries * 1000);
  }
});

const main = Effect.gen(function* () {
  const repo = process.env.GITHUB_REPOSITORY;
  const pr = process.env.PR_NUMBER;
  if (!repo || !pr) return yield* new Failure({ message: 'Missing GITHUB_REPOSITORY / PR_NUMBER' });
  if (!(yield* cli('pr', 'comment', '--help')).includes('--attach')) {
    return yield* new Failure({ message: 'GitHub CLI with gh pr comment --attach support is required; upgrade gh.' });
  }
  const fs = yield* FileSystem;
  const reportPath = process.env.REPORT || `.${context}/out/report.json`;
  const commentsPath = path.join(path.dirname(reportPath), 'upload-comments.json');

  if (process.argv.includes('--cleanup')) {
    // Also runs after a failed or cancelled job, so the upload step may never have started.
    if (!(yield* fs.exists(commentsPath))) return;
    const ids = yield* parseJson(yield* fs.readFileString(commentsPath));
    if (!Array.isArray(ids) || !ids.every((id: unknown) => typeof id === 'string')) {
      return yield* new Failure({ message: `${commentsPath} is not a list of comment ids` });
    }
    for (const id of ids) {
      yield* cli('api', '--method', 'DELETE', `repos/${repo}/issues/comments/${id}`).pipe(
        Effect.catch(({ message }) =>
          Effect.sync(() => {
            process.exitCode = 1;
            console.error(`Cannot delete upload comment ${id}: ${message}`);
          }),
        ),
      );
    }
    return;
  }

  const reportJson = yield* fs.readFileString(reportPath);
  const report = yield* attempt(() => parseReport(reportJson));
  // The comment shows no unchanged story, which can have an image all the same, for the HTML report.
  const shown = report.items.filter((i) => i.status !== 'unchanged');
  const files = [...new Set(shown.flatMap((i) => Object.values(i.images || {})))];
  if (files.length && (!token || /^(ghs_|ghr_)/.test(token))) {
    return yield* new Failure({
      message:
        'Set attachment-token to a user PAT or OAuth token with repository push access; Actions GITHUB_TOKEN cannot upload attachments.',
    });
  }
  const commentIds: string[] = [];
  const recordIds = (ids: string[]) => fs.writeFileString(commentsPath, JSON.stringify(ids));
  yield* recordIds([]);
  const imageUrls: Record<string, string> = {};
  const writeReport = Effect.suspend(() => fs.writeFileString(reportPath, JSON.stringify({ ...report, imageUrls }, null, 2)));
  const batchCount = Math.ceil(files.length / 50);
  for (let start = 0; start < files.length; start += 50) {
    const batch = files.slice(start, start + 50);
    const progress = `batch ${start / 50 + 1}/${batchCount} (images ${start + 1}–${start + batch.length} of ${files.length})`;
    yield* Effect.promise(() => setProgress('pending', `Uploading images: ${progress}`));
    const localFiles = batch.map((file) => path.resolve(path.dirname(reportPath), file));
    for (const file of localFiles) {
      if ((yield* fs.stat(file)).size > 10 * 1024 * 1024) {
        return yield* new Failure({ message: `Image exceeds GitHub attachment limit: ${file}` });
      }
    }
    const bodyFile = path.join(path.dirname(reportPath), 'attachments.md');
    // Collapse the images so the temporary upload comment stays compact in the PR timeline.
    yield* fs.writeFileString(
      bodyFile,
      `<details><summary>Uploading ${context} images · ${progress}…</summary>\n\n` +
        localFiles.map((file, i) => `![storydiff-${i}](${file})`).join('\n') +
        '\n\n</details>',
    );
    const attached = localFiles.flatMap((file) => ['--attach', file]);
    const url = (yield* cli('pr', 'comment', pr, '--repo', repo, '--body-file', bodyFile, ...attached).pipe(
      // gh can create the comment and still exit non-zero when one attachment fails.
      // Record that comment so cleanup can remove it.
      Effect.tapError(({ stdout }) => {
        const failedId = stdout.match(/#issuecomment-(\d+)/)?.[1];
        return failedId ? recordIds([...commentIds, failedId]) : Effect.void;
      }),
    )).trim();
    const id = url.match(/#issuecomment-(\d+)$/)?.[1];
    if (!id) return yield* new Failure({ message: `Cannot identify upload comment: ${url}` });
    commentIds.push(id);
    yield* recordIds(commentIds);
    const body = yield* readUploadComment(repo, id);
    for (const [i, file] of batch.entries()) {
      const uploaded = body.match(new RegExp(`!\\[storydiff-${i}\\]\\((https://[^\\s)]+)\\)`))?.[1];
      if (!uploaded) return yield* new Failure({ message: `Missing attachment URL for ${file}` });
      imageUrls[file] = uploaded;
    }
    // Keep uploads referenced until the sticky report has been published.
    yield* writeReport;
  }
  yield* writeReport;
  yield* Effect.promise(() => setProgress('pending', 'Posting report…'));
});

runMain(main);
