// The calls to GitHub's API, for evaluate.ts. It runs on the approval path, before any npm install,
// with a token that can write: nothing from npm.

import fs from 'node:fs';

const STATUS_CONTEXT = 'storydiff';
/** Comments are read 100 to a page, up to this many pages. */
const MAX_PAGES = 100;

export type GhComment = {
  id: number;
  body: string;
  html_url: string;
  /** When the comment was last written (created or edited), by GitHub's clock. */
  updated_at: string;
  user?: { type?: string; login?: string };
};

/** What the calls are about: the pull request, and the commit its status attaches to (none: no status is set). */
type Target = { token: string; repo: string; pr: string; headSha: string };

/** GitHub's API, for one pull request. */
export function github({ token, repo, pr, headSha }: Target) {
  const api = process.env.GITHUB_API_URL || 'https://api.github.com';
  const headers: Record<string, string> = {
    authorization: `Bearer ${token}`,
    accept: 'application/vnd.github+json',
    'x-github-api-version': '2022-11-28',
    'content-type': 'application/json',
    'user-agent': 'storydiff',
  };
  /** Send a request. An error status throws, but for a 404 with `isMissingOk`: then the answer is undefined. */
  async function gh<T = unknown>(method: string, url: string, bodyObj?: unknown, isMissingOk = false): Promise<T> {
    const res = await fetch(url, { method, headers, body: bodyObj ? JSON.stringify(bodyObj) : undefined });
    if (isMissingOk && res.status === 404) {
      await res.text();
      return undefined as T;
    }
    if (!res.ok) throw new Error(`${method} ${url} -> ${res.status} ${await res.text()}`);
    if (res.status === 204) return undefined as T;
    const data: T = await res.json();
    return data;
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
      return (await gh<{ login: string }>('GET', `${api}/user`)).login;
    } catch (err) {
      errors.push((err as Error).message);
    }
    try {
      const graphql = process.env.GITHUB_GRAPHQL_URL || `${api}/graphql`;
      const { data } = await gh<{ data?: { viewer?: { login: string; __typename: string } } }>('POST', graphql, {
        query: '{ viewer { login __typename } }',
      });
      const viewer = data?.viewer;
      if (viewer?.login) return viewer.__typename === 'Bot' && !viewer.login.endsWith('[bot]') ? `${viewer.login}[bot]` : viewer.login;
      errors.push('GraphQL viewer: no login');
    } catch (err) {
      errors.push((err as Error).message);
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
      const batch = await gh<GhComment[]>('GET', `${api}/repos/${repo}/issues/${pr}/comments?per_page=100&page=${page}`);
      all.push(...batch);
      if (batch.length < 100) return all;
      if (page === MAX_PAGES) throw new Error(`#${pr} has more than ${MAX_PAGES * 100} comments: too many to read them all.`);
    }
  }

  const createComment = (body: string): Promise<GhComment> => gh('POST', `${api}/repos/${repo}/issues/${pr}/comments`, { body });

  const editComment = (id: number, body: string): Promise<GhComment> => gh('PATCH', `${api}/repos/${repo}/issues/comments/${id}`, { body });

  /** Delete a comment; one that is gone already is no error. */
  const deleteComment = (id: number): Promise<void> => gh('DELETE', `${api}/repos/${repo}/issues/comments/${id}`, undefined, true);

  /** The access a person has to the repository (see canApprove()), or undefined when they are no collaborator. */
  async function permissionOf(login: string): Promise<string | undefined> {
    const url = `${api}/repos/${repo}/collaborators/${encodeURIComponent(login)}/permission`;
    const answer = await gh<{ permission: string } | undefined>('GET', url, undefined, true);
    return answer?.permission;
  }

  async function setStatus(state: 'success' | 'failure' | 'error', description: string, target_url?: string): Promise<void> {
    if (!headSha) {
      console.log('no HEAD_SHA; skipping commit status');
      return;
    }
    // GitHub refuses a status with a 4-byte character, such as an emoji, or with more than 140 characters.
    const text = description.replace(/[\u{10000}-\u{10FFFF}]/gu, '?').slice(0, 140);
    await gh('POST', `${api}/repos/${repo}/statuses/${headSha}`, {
      state,
      context: STATUS_CONTEXT,
      description: text,
      target_url,
    });
    console.log(`status=${state} · ${text}`);
    // The action's last step leaves a status that is set here as it is.
    if (process.env.GITHUB_OUTPUT) fs.appendFileSync(process.env.GITHUB_OUTPUT, 'status-set=true\n');
  }

  return { whoAmI, fetchComments, createComment, editComment, deleteComment, permissionOf, setStatus };
}
