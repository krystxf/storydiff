// The calls to GitHub's API, for evaluate.ts and status.ts. It runs on the approval path, before any
// npm install, with a token that can write: nothing from npm.

import fs from 'node:fs';

import { isRecord } from './report-check.ts';

/** GitHub Enterprise Server has its own. */
export const API = process.env.GITHUB_API_URL || 'https://api.github.com';
export const STATUS_CONTEXT = 'storydiff';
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

/**
 * The authorization header. fetch() repeats a header that it refuses in its error, token and all, so
 * a token it would refuse stops here. White space at the end is fine: fetch() leaves it out.
 */
function bearer(token: string): string {
  if (/^[\x21-\x7e]+[\t\n\r ]*$/.test(token)) return `Bearer ${token}`;
  throw new Error('The GitHub token has a line break, a space or another character that no token has. Check the secret it comes from.');
}

/** Send one request, and give the response whatever its status. */
export const send = async (token: string, method: string, url: string, body?: unknown): Promise<Response> =>
  fetch(url, {
    method,
    headers: {
      authorization: bearer(token),
      accept: 'application/vnd.github+json',
      'x-github-api-version': '2022-11-28',
      'content-type': 'application/json',
      'user-agent': 'storydiff',
    },
    body: body ? JSON.stringify(body) : undefined,
  });

/** The message of whatever was thrown. */
export const messageOf = (err: unknown): string => (err instanceof Error ? err.message : String(err));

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
  /** The answer to a request. An error status throws, but for a 404 with `isMissingOk`: then the answer is undefined. */
  async function gh(
    method: string,
    url: string,
    { body, isMissingOk = false }: { body?: unknown; isMissingOk?: boolean } = {},
  ): Promise<unknown> {
    const res = await send(token, method, url, body);
    const text = await res.text();
    if (res.status === 204 || (isMissingOk && res.status === 404)) return undefined;
    if (!res.ok) throw new Error(`${method} ${url} -> ${res.status} ${text}`);
    return JSON.parse(text);
  }

  /**
   * Who the token belongs to: the only author whose report comments this run updates or deletes.
   * The workflow's own token is github-actions[bot] (the action says so in STORYDIFF_DEFAULT_TOKEN);
   * a user token is that user (GET /user); a GitHub App's token is its bot, which GET /user refuses
   * and GraphQL's viewer names.
   */
  async function whoAmI(): Promise<string> {
    if (process.env.STORYDIFF_DEFAULT_TOKEN === 'true') return 'github-actions[bot]';
    const errors: string[] = [];
    try {
      const user = await gh('GET', `${API}/user`);
      if (isRecord(user) && typeof user.login === 'string') return user.login;
      errors.push('GET /user: no login');
    } catch (err) {
      errors.push(messageOf(err));
    }
    try {
      const graphql = process.env.GITHUB_GRAPHQL_URL || `${API}/graphql`;
      const answer = await gh('POST', graphql, { body: { query: '{ viewer { login __typename } }' } });
      const viewer = isRecord(answer) && isRecord(answer.data) ? answer.data.viewer : undefined;
      if (isRecord(viewer) && typeof viewer.login === 'string' && viewer.login) {
        return viewer.__typename === 'Bot' && !viewer.login.endsWith('[bot]') ? `${viewer.login}[bot]` : viewer.login;
      }
      errors.push('GraphQL viewer: no login');
    } catch (err) {
      errors.push(messageOf(err));
    }
    throw new Error(
      `Cannot tell which account github-token belongs to, so the report comment cannot be found safely:\n${errors.join('\n')}`,
    );
  }

  /**
   * Every comment of the pull request, page by page: the report's own comments and the approvals
   * can be anywhere. Past MAX_PAGES pages (10,000 comments) it stops rather than miss some.
   */
  async function fetchComments(): Promise<GhComment[]> {
    const all: GhComment[] = [];
    for (let page = 1; ; page++) {
      const batch = await gh('GET', `${API}/repos/${repo}/issues/${pr}/comments?per_page=100&page=${page}`);
      if (!Array.isArray(batch)) throw new Error("GitHub's answer is not a list of comments");
      if (page > MAX_PAGES && batch.length) {
        throw new Error(
          `#${pr} has more than ${MAX_PAGES * 100} comments: too many to read them all. Delete some, or open a new pull request.`,
        );
      }
      all.push(...batch.map(checkComment));
      if (batch.length < 100) return all;
    }
  }

  const createComment = async (body: string): Promise<GhComment> =>
    checkComment(await gh('POST', `${API}/repos/${repo}/issues/${pr}/comments`, { body: { body } }));

  const editComment = async (id: number, body: string): Promise<GhComment> =>
    checkComment(await gh('PATCH', `${API}/repos/${repo}/issues/comments/${id}`, { body: { body } }));

  /** Delete a comment; one that is gone already is no error. */
  async function deleteComment(id: number): Promise<void> {
    await gh('DELETE', `${API}/repos/${repo}/issues/comments/${id}`, { isMissingOk: true });
  }

  /** The access a person has to the repository (see canApprove()), or undefined when they are no collaborator. */
  async function permissionOf(login: string): Promise<string | undefined> {
    const answer = await gh('GET', `${API}/repos/${repo}/collaborators/${encodeURIComponent(login)}/permission`, { isMissingOk: true });
    if (answer === undefined) return undefined;
    if (isRecord(answer) && typeof answer.permission === 'string') return answer.permission;
    throw new Error("GitHub's answer has no permission");
  }

  async function setStatus(state: 'success' | 'failure' | 'error', description: string, target_url?: string): Promise<void> {
    if (!headSha) {
      console.log('no HEAD_SHA; skipping commit status');
      return;
    }
    // GitHub refuses a status with a 4-byte character, such as an emoji, or with more than 140 characters.
    const text = description.replace(/[\u{10000}-\u{10FFFF}]/gu, '?').slice(0, 140);
    await gh('POST', `${API}/repos/${repo}/statuses/${headSha}`, {
      body: { state, context: STATUS_CONTEXT, description: text, target_url },
    });
    console.log(`status=${state} · ${text}`);
    // The action's last step leaves a status that is set here as it is.
    if (process.env.GITHUB_OUTPUT) fs.appendFileSync(process.env.GITHUB_OUTPUT, 'status-set=true\n');
  }

  return { whoAmI, fetchComments, createComment, editComment, deleteComment, permissionOf, setStatus };
}
