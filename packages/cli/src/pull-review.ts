// The reviews of a pull request, from GitHub to a decision: who wrote and edited which comment, who owns
// the stories, and who may write. review-decision.ts decides. Part of the approval path: from npm only effect.

import * as Effect from 'effect/Effect';

import type { GhComment, GitHub } from './github.ts';
import type { CheckedItem, CheckedReport } from './report-check.ts';
import { decide, loginsToCheck, type Decision, type ReviewComment } from './review-decision.ts';

type PullComment = ReviewComment & { url: string; avatar: string; profile: string };
export type PullDecision = Decision<PullComment>;

const LOOK = /^[0-9a-f]{16}$/;
/**
 * Whether the report says what a changed story looks like (evaluate.ts --record-looks): a hash of its key
 * and of its head screenshot's bytes (16 hex digits). A review names it. Reports of older versions do not
 * have it.
 */
export const hasLook = (i: CheckedItem): i is CheckedItem & { look: string } => typeof i.look === 'string' && LOOK.test(i.look);

/**
 * Whether a permission, as GET /repos/{repo}/collaborators/{login}/permission gives it, counts:
 * write access or more. GitHub reports maintain as write, triage as read, and a custom role as
 * the base role it extends.
 */
export const canApprove = (permission: string | undefined): boolean => permission === 'admin' || permission === 'write';

/**
 * The answers that say this token may not read who has access (GitHub's words): they are the same on
 * every run. A rate limit is a 403 too, but it passes.
 */
const MAY_NOT_ASK = /^GET \S+ -> 403 [^]*(?:Must have push access|Resource not accessible by)/;

/** The changed stories as decide() asks for them. One without a look, or whose file is not known, has none
 *  that a review or CODEOWNERS could name. Only an iOS or an Android app never says which file a story is in. */
const storiesOf = ({ items, platform }: CheckedReport): { key: string; look: string; file: string | null }[] => {
  const unknown = platform === 'ios' || platform === 'android' ? null : '';
  return items.filter((i) => i.status === 'changed').map((i) => ({ key: i.key, look: hasLook(i) ? i.look : '', file: i.file ?? unknown }));
};

/** What the changed stories are without any review. */
export const unreviewed = (report: CheckedReport): PullDecision =>
  decide({ stories: storiesOf(report), comments: [], codeowners: undefined, canWrite: new Map() });

/**
 * What the comments decide. Any failure ends the run, but one: with a token that may not ask who has
 * access, nobody's word counts.
 */
export const reviewPullRequest = Effect.fnUntraced(function* (gh: GitHub, report: CheckedReport, comments: GhComment[], baseRef: string) {
  const stories = storiesOf(report);
  const codeowners = yield* gh.codeowners(baseRef);
  // After the comments: one that is not in here was deleted in between.
  const editors = yield* gh.fetchEditors;
  const written = comments.flatMap(({ user, html_url }): PullComment[] => {
    const edit = editors.get(html_url);
    if (!user || !edit) return [];
    const { editor, body, postedAt, writtenAt } = edit; // from one answer: an edit in between must not give an old text a new time
    const { login, avatar_url: avatar, html_url: profile } = user;
    const edited = editor && { editor, postedAt: Date.parse(postedAt) };
    return [{ login, ...edited, body, editedAt: Date.parse(writtenAt), url: html_url, avatar, profile }];
  });
  const canWrite = new Map<string, boolean>();
  for (const login of loginsToCheck({ stories, comments: written, codeowners })) {
    const permission = yield* gh.permissionOf(login).pipe(
      Effect.catchIf(
        ({ message }) => MAY_NOT_ASK.test(message),
        ({ message }) =>
          Effect.sync(() => {
            console.log(`::warning::Cannot check the access of ${login}, so their review does not count (${message.split('\n')[0]}).`);
            return undefined;
          }),
      ),
    );
    canWrite.set(login, canApprove(permission));
  }
  return decide({ stories, comments: written, codeowners, canWrite });
});
