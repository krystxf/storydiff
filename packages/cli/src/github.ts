// The calls to GitHub's API, for evaluate.ts. It runs on the approval path, with a token that can
// write: from npm only effect.

import * as Data from 'effect/Data';
import * as Effect from 'effect/Effect';
import { FileSystem } from 'effect/FileSystem';

import { messageOf } from './errors.ts';
import { isRecord } from './report-check.ts';
import { API, send, STATUS_CONTEXT } from './status.ts';

/** Comments are read 100 to a page, up to this many pages. */
const MAX_PAGES = 100;

export type GhComment = {
  id: number;
  body: string;
  html_url: string;
  /** When the comment was last written (created or edited), by GitHub's clock. */
  updated_at: string;
  /** Missing when the account is gone. */
  user?: { type: string; login: string };
};

/** A request that GitHub refused or did not answer, or an answer of another shape than its API has. */
export class GitHubError extends Data.TaggedError('GitHubError')<{ readonly message: string; readonly cause?: unknown }> {}

/** What `read` makes of an answer; what it throws becomes a GitHubError. */
const reading = <A>(read: () => A): Effect.Effect<A, GitHubError> =>
  Effect.try({ try: read, catch: (cause) => new GitHubError({ message: messageOf(cause), cause }) });

// What is read of GitHub's answers is checked here, so that nothing is decided from another shape.

function checkComment(value: unknown): GhComment {
  if (isRecord(value)) {
    const { id, body = '', html_url, updated_at, user } = value; // GitHub's schema lets the body be missing
    if (typeof id === 'number' && typeof body === 'string' && typeof html_url === 'string' && typeof updated_at === 'string') {
      return { id, body, html_url, updated_at, user: checkUser(user) };
    }
  }
  throw new Error("GitHub's answer has a comment with a wrong id, body, address or time");
}

/** Who wrote a comment: null in GitHub's answer when the account is gone. */
function checkUser(user: unknown): GhComment['user'] {
  if (user === null || user === undefined) return undefined;
  if (isRecord(user) && typeof user.login === 'string' && typeof user.type === 'string') return { login: user.login, type: user.type };
  throw new Error("GitHub's answer has a comment whose author has no login or type");
}

/** What the calls are about: the pull request, and the commit its status attaches to (none: no status is set). */
type Target = { token: string; repo: string; pr: string; headSha: string };

/** GitHub's API, for one pull request. */
export function github({ token, repo, pr, headSha }: Target) {
  /** The answer to a request. An error status fails, but for a 404 with `isMissingOk`: then the answer is undefined. */
  const gh = Effect.fnUntraced(function* (
    method: string,
    url: string,
    { body, isMissingOk = false }: { body?: unknown; isMissingOk?: boolean } = {},
  ): Effect.fn.Return<unknown, GitHubError> {
    const { status, ok, text } = yield* Effect.tryPromise({
      try: async () => {
        const res = await send(token, method, url, body);
        return { status: res.status, ok: res.ok, text: await res.text() };
      },
      catch: (cause) => new GitHubError({ message: messageOf(cause), cause }),
    });
    if (status === 204 || (isMissingOk && status === 404)) return undefined;
    if (!ok) return yield* new GitHubError({ message: `${method} ${url} -> ${status} ${text}` });
    return yield* reading((): unknown => JSON.parse(text));
  });

  const loginOfUser = Effect.gen(function* () {
    const user = yield* gh('GET', `${API}/user`);
    if (isRecord(user) && typeof user.login === 'string') return user.login;
    return yield* new GitHubError({ message: 'GET /user: no login' });
  });
  const loginOfViewer = Effect.gen(function* () {
    const graphql = process.env.GITHUB_GRAPHQL_URL || `${API}/graphql`;
    const answer = yield* gh('POST', graphql, { body: { query: '{ viewer { login __typename } }' } });
    const viewer = isRecord(answer) && isRecord(answer.data) ? answer.data.viewer : undefined;
    if (isRecord(viewer) && typeof viewer.login === 'string' && viewer.login) {
      return viewer.__typename === 'Bot' && !viewer.login.endsWith('[bot]') ? `${viewer.login}[bot]` : viewer.login;
    }
    return yield* new GitHubError({ message: 'GraphQL viewer: no login' });
  });
  /**
   * Who the token belongs to: the only author whose report comments this run updates or deletes.
   * The workflow's own token is github-actions[bot] (the action says so in STORYDIFF_DEFAULT_TOKEN);
   * a user token is that user (GET /user); a GitHub App's token is its bot, which GET /user refuses
   * and GraphQL's viewer names.
   */
  const whoAmI: Effect.Effect<string, GitHubError> =
    process.env.STORYDIFF_DEFAULT_TOKEN === 'true'
      ? Effect.succeed('github-actions[bot]')
      : loginOfUser.pipe(
          Effect.catch((asUser) =>
            Effect.mapError(
              loginOfViewer,
              (asViewer) =>
                new GitHubError({
                  message: `Cannot tell which account github-token belongs to, so the report comment cannot be found safely:\n${asUser.message}\n${asViewer.message}`,
                }),
            ),
          ),
        );

  /**
   * Every comment of the pull request, page by page: the report's own comments and the approvals
   * can be anywhere. Past MAX_PAGES pages (10,000 comments) it stops rather than miss some.
   */
  const fetchComments = Effect.gen(function* () {
    const all: GhComment[] = [];
    for (let page = 1; ; page++) {
      const batch = yield* gh('GET', `${API}/repos/${repo}/issues/${pr}/comments?per_page=100&page=${page}`);
      if (!Array.isArray(batch)) return yield* new GitHubError({ message: "GitHub's answer is not a list of comments" });
      if (page > MAX_PAGES && batch.length) {
        return yield* new GitHubError({
          message: `#${pr} has more than ${MAX_PAGES * 100} comments: too many to read them all. Delete some, or open a new pull request.`,
        });
      }
      all.push(...(yield* reading(() => batch.map(checkComment))));
      if (batch.length < 100) return all;
    }
  });

  const asComment = Effect.flatMap((answer: unknown) => reading(() => checkComment(answer)));
  const createComment = (body: string) => gh('POST', `${API}/repos/${repo}/issues/${pr}/comments`, { body: { body } }).pipe(asComment);
  const editComment = (id: number, body: string) =>
    gh('PATCH', `${API}/repos/${repo}/issues/comments/${id}`, { body: { body } }).pipe(asComment);

  /** Delete a comment; one that is gone already is no error. */
  const deleteComment = (id: number) => gh('DELETE', `${API}/repos/${repo}/issues/comments/${id}`, { isMissingOk: true });

  /** The access a person has to the repository (see canApprove()), or undefined when they are no collaborator. */
  const permissionOf = Effect.fnUntraced(function* (login: string) {
    const answer = yield* gh('GET', `${API}/repos/${repo}/collaborators/${encodeURIComponent(login)}/permission`, { isMissingOk: true });
    if (answer === undefined) return undefined;
    if (isRecord(answer) && typeof answer.permission === 'string') return answer.permission;
    return yield* new GitHubError({ message: "GitHub's answer has no permission" });
  });

  const setStatus = Effect.fnUntraced(function* (state: 'success' | 'failure' | 'error', description: string, target_url?: string) {
    if (!headSha) {
      console.log('no HEAD_SHA; skipping commit status');
      return;
    }
    // GitHub refuses a status with a 4-byte character, such as an emoji, or with more than 140 characters.
    const text = description.replace(/[\u{10000}-\u{10FFFF}]/gu, '?').slice(0, 140);
    yield* gh('POST', `${API}/repos/${repo}/statuses/${headSha}`, {
      body: { state, context: STATUS_CONTEXT, description: text, target_url },
    });
    console.log(`status=${state} · ${text}`);
    // The action's last step leaves a status that is set here as it is.
    if (process.env.GITHUB_OUTPUT)
      yield* (yield* FileSystem).writeFileString(process.env.GITHUB_OUTPUT, 'status-set=true\n', { flag: 'a' });
  });

  return { whoAmI, fetchComments, createComment, editComment, deleteComment, permissionOf, setStatus };
}
