// The calls to GitHub's API, for evaluate.ts and status.ts. It runs on the approval path, before any
// npm install, with a token that can write: nothing from npm.

import fs from 'node:fs';

import { messageOf } from './errors.ts';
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
  /** Missing when the account is gone. The addresses are of the picture and the profile. */
  user?: { type: string; login: string; avatar_url: string; html_url: string };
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
  if (isRecord(user)) {
    const { login, type, avatar_url, html_url } = user;
    if (typeof login === 'string' && typeof type === 'string' && typeof avatar_url === 'string' && typeof html_url === 'string') {
      return { login, type, avatar_url, html_url };
    }
  }
  throw new Error("GitHub's answer has a comment whose author has no login, type, picture or profile");
}

/** An account in a GraphQL answer, named as the REST API does: a bot with `[bot]`. */
function actorLogin(actor: unknown): string | undefined {
  if (!isRecord(actor) || typeof actor.login !== 'string' || !actor.login) return undefined;
  return actor.__typename === 'Bot' && !actor.login.endsWith('[bot]') ? `${actor.login}[bot]` : actor.login;
}

const EDITORS = `query ($owner: String!, $name: String!, $pr: Int!, $after: String) {
  repository(owner: $owner, name: $name) { pullRequest(number: $pr) { comments(first: 100, after: $after) {
    nodes { url lastEditedAt editor { login __typename } }
    pageInfo { hasNextPage endCursor }
  } } }
}`;
/** GitHub takes a CODEOWNERS file from the first of these. */
const CODEOWNERS_FILES = ['.github/CODEOWNERS', 'CODEOWNERS', 'docs/CODEOWNERS'];

/** What the calls are about: the pull request, and the commit its status attaches to (none: no status is set). */
type Target = { token: string; repo: string; pr: string; headSha: string };

export type GitHub = ReturnType<typeof github>;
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

  /** The `data` of a GraphQL answer. */
  async function graphql(query: string, variables?: Record<string, unknown>): Promise<Record<string, unknown>> {
    const answer = await gh('POST', process.env.GITHUB_GRAPHQL_URL || `${API}/graphql`, { body: { query, variables } });
    if (isRecord(answer) && isRecord(answer.data) && !answer.errors) return answer.data;
    throw new Error(`GraphQL: ${JSON.stringify(isRecord(answer) ? answer.errors : answer)}`);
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
      const { viewer } = await graphql('{ viewer { login __typename } }');
      const login = actorLogin(viewer);
      if (login) return login;
      errors.push('GraphQL viewer: no login');
    } catch (err) {
      errors.push(messageOf(err));
    }
    throw new Error(
      `Cannot tell which account github-token belongs to, so the report comment cannot be found safely:\n${errors.join('\n')}`,
    );
  }

  /**
   * Every comment of the pull request, page by page: the report's own comments and the reviews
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

  /**
   * Who last edited each comment of the pull request, by the comment's address; undefined when nobody did.
   * Only GraphQL knows. An editor whose account is gone is `ghost`, as GitHub shows them.
   */
  async function fetchEditors(): Promise<Map<string, string | undefined>> {
    const editors = new Map<string, string | undefined>();
    const [owner, name] = repo.split('/');
    let after: string | undefined;
    do {
      const { repository } = await graphql(EDITORS, { owner, name, pr: Number(pr), after });
      const pull = isRecord(repository) ? repository.pullRequest : undefined;
      const comments = isRecord(pull) ? pull.comments : undefined;
      if (!isRecord(comments) || !Array.isArray(comments.nodes) || !isRecord(comments.pageInfo)) {
        throw new Error("GitHub's answer does not say who edited the comments");
      }
      for (const node of comments.nodes) {
        if (!isRecord(node) || typeof node.url !== 'string') throw new Error("GitHub's answer has a comment without an address");
        editors.set(node.url, actorLogin(node.editor) ?? (node.lastEditedAt ? 'ghost' : undefined));
      }
      const { hasNextPage, endCursor } = comments.pageInfo;
      after = hasNextPage && typeof endCursor === 'string' ? endCursor : undefined;
    } while (after);
    return editors;
  }

  /** The branch the pull request goes into, and whether the repository is private. */
  async function pullRequest(): Promise<{ baseRef: string; isPrivate: boolean }> {
    const answer = await gh('GET', `${API}/repos/${repo}/pulls/${pr}`);
    const base = isRecord(answer) ? answer.base : undefined;
    if (isRecord(base) && typeof base.ref === 'string' && isRecord(base.repo) && typeof base.repo.private === 'boolean') {
      return { baseRef: base.ref, isPrivate: base.repo.private };
    }
    throw new Error("GitHub's answer has no base branch of the pull request");
  }

  /** The text of the branch's CODEOWNERS; undefined when it has none. */
  async function codeowners(ref: string): Promise<string | undefined> {
    const contents = (path: string, isMissingOk: boolean): Promise<unknown> =>
      gh('GET', `${API}/repos/${repo}/contents/${path}?ref=${encodeURIComponent(ref)}`, { isMissingOk });
    for (const file of CODEOWNERS_FILES) {
      const answer = await contents(file, true);
      if (answer === undefined) continue;
      if (isRecord(answer) && answer.encoding === 'base64' && typeof answer.content === 'string') {
        return Buffer.from(answer.content, 'base64').toString('utf8');
      }
      throw new Error(`Cannot read ${file} of ${ref}`);
    }
    // A token that may not read files gets the same 404: then the owners are not known, not missing.
    if (!Array.isArray(await contents('', true))) {
      throw new Error('Cannot look for CODEOWNERS: github-token needs `contents: read` in the permissions of the job.');
    }
    return undefined;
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

  async function setStatus(state: 'success' | 'failure' | 'pending' | 'error', description: string, target_url?: string): Promise<void> {
    if (!headSha) {
      console.log('the commit status stays as it is');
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

  return {
    whoAmI,
    fetchComments,
    fetchEditors,
    pullRequest,
    codeowners,
    createComment,
    editComment,
    deleteComment,
    permissionOf,
    setStatus,
  };
}
