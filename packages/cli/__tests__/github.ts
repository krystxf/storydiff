/* oxlint-disable typescript/no-unsafe-type-assertion */
// A stand-in for the GitHub REST API on a free local port: the scripts call it when
// GITHUB_API_URL points at it. It answers the endpoints they use from memory and records every
// request. The scripts run as child processes (run()), never with spawnSync: the fake answers from
// this process's event loop.

import { execFile } from 'node:child_process';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';

const SCRIPTS = path.join(import.meta.dirname, '..', 'src');

export type Sent = { method: string; path: string; body: unknown };
type Answer = { status: number; body?: unknown };
export type FakeUser = { login: string; type: 'User' | 'Bot' };
export type FakeComment = {
  id: number;
  body: string;
  html_url: string;
  author_association: string;
  user: FakeUser;
  created_at: string;
  updated_at: string;
  /** Who last edited it, when someone did: only GraphQL says so. */
  editor?: FakeUser;
  /** When they did. `updated_at` is not that time: it also moves when somebody hides the comment. */
  edited_at?: string;
};

const iso = (ms: number): string => new Date(ms).toISOString().replace(/\.\d{3}Z$/, 'Z');

/** A comment as the REST API gives it: without its editor, and with its author's picture and page. */
const asSent = ({ user, ...comment }: FakeComment): object => ({
  ...comment,
  editor: undefined,
  edited_at: undefined,
  user: user.type
    ? { ...user, avatar_url: `https://avatars.example/${user.login}`, html_url: `https://github.example/${user.login}` }
    : user,
});

export class FakeGitHub {
  url = '';
  /** Every request, in order. */
  sent: Sent[] = [];
  /** The commit statuses set, in order. */
  statuses: { sha: string; state: string; context: string; description: string; target_url?: string }[] = [];
  /** The pull request's comments, oldest first. */
  comments: FakeComment[] = [];
  /**
   * Who the token belongs to: the author of the comments the scripts write. GET /user answers for
   * a user's token and refuses a bot's, as for a GitHub App installation token; GraphQL's viewer
   * answers for both, unless `graphql` is off (that one question).
   */
  me: FakeUser = { login: 'github-actions[bot]', type: 'Bot' };
  graphql = true;
  /** The base branch's .github/CODEOWNERS. */
  codeowners: string | undefined;
  /** Whether the token may read files: without it, GitHub says that nothing is there. */
  canReadFiles = true;
  /**
   * What GET /repos/{repo}/collaborators/{login}/permission answers, by login: a permission
   * (admin, write, read, none), an HTTP status for an error, or a whole answer. A missing login is a 404.
   */
  permissions: Record<string, string | number | Answer> = {};
  /** What reading the comments answers instead of them: an HTTP status, or 0 for the comments. */
  commentsError = 0;
  /** What GraphQL's answer with the comments says about the next page, instead of the truth. */
  pageInfo: object | undefined;
  /** What happens right after the comments were read. */
  afterComments = (): void => {};
  /** What setting a commit status answers instead of doing it: an HTTP status, or 0 to set it. */
  statusError = 0;
  /** What deleting a comment answers instead of doing it: an HTTP status, or 0 to delete. */
  deleteError = 0;
  /** How many more comments can be created: past them, creating one answers 502. */
  createsLeft = Infinity;
  /** GitHub's clock, in milliseconds: every comment written moves it on by a second. */
  now = Date.parse('2026-06-01T12:00:00Z');
  private nextId = 1;
  private server = http.createServer((req, res) => {
    let raw = '';
    req.setEncoding('utf8'); // a character can be split between two chunks
    req.on('data', (chunk: string) => (raw += chunk));
    req.on('end', () => {
      const url = new URL(req.url ?? '/', this.url);
      const body: unknown = raw ? JSON.parse(raw) : undefined;
      this.sent.push({ method: req.method ?? '', path: url.pathname, body });
      const answer = this.answer(req.method ?? '', url, body);
      res.writeHead(answer.status, { 'content-type': 'application/json', date: new Date(this.now).toUTCString() });
      res.end(answer.body === undefined ? '' : JSON.stringify(answer.body));
    });
  });

  async start(): Promise<this> {
    await new Promise<void>((resolve) => this.server.listen(0, '127.0.0.1', resolve));
    this.url = `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`;
    return this;
  }

  async close(): Promise<void> {
    await new Promise((resolve) => this.server.close(resolve));
  }

  /** Add a comment, as `user` wrote it now. */
  comment(user: FakeUser | string, body: string, extra: Partial<FakeComment> = {}): FakeComment {
    const author = typeof user === 'string' ? { login: user, type: 'User' as const } : user;
    const at = iso((this.now += 1000));
    const c: FakeComment = {
      id: this.nextId++,
      body,
      html_url: `https://github.example/o/r/pull/1#issuecomment-${this.nextId}`,
      author_association: 'MEMBER',
      user: author,
      created_at: at,
      updated_at: at,
      ...extra,
    };
    this.comments.push(c);
    return c;
  }

  /** Write a comment anew, as `editor` does now. */
  edit(comment: FakeComment, body: string, editor = comment.user): void {
    const at = iso((this.now += 1000));
    Object.assign(comment, { body, editor, edited_at: at, updated_at: at });
  }

  /** Hide a comment: that is no edit, but `updated_at` moves (seen on 2026-12-23; for showing it again it is likely). */
  hide(comment: FakeComment): void {
    comment.updated_at = iso((this.now += 1000));
  }

  /** The bodies of the comments `login` wrote. */
  bodiesBy(login = this.me.login): string[] {
    return this.comments.filter((c) => c.user.login === login).map((c) => c.body);
  }

  /** GraphQL's answer to who edited the comments and when, from the one at `from`. */
  private editors(from: number): object {
    const name = ({ login, type }: FakeUser) => ({ login: login.replace(/\[bot\]$/, ''), __typename: type });
    const nodes = this.comments.slice(from, from + 100).map(({ html_url, body, editor, created_at, edited_at }) => ({
      url: html_url,
      body: body ?? '', // GraphQL always sends one
      createdAt: created_at,
      lastEditedAt: edited_at ?? null,
      editor: editor ? name(editor) : null,
    }));
    const pageInfo = this.pageInfo ?? { hasNextPage: this.comments.length > from + 100, endCursor: String(from + 100) };
    return { repository: { pullRequest: { comments: { nodes, pageInfo } } } };
  }

  private answer(method: string, url: URL, body: unknown): Answer {
    const route = `${method} ${url.pathname}`;
    let m: RegExpMatchArray | null;
    if (route === 'GET /user') {
      return this.me.type === 'User'
        ? { status: 200, body: { login: this.me.login, type: 'User' } }
        : { status: 403, body: { message: 'Resource not accessible by integration' } };
    }
    if (route === 'POST /graphql') {
      const { query, variables } = body as { query: string; variables?: { after?: string } };
      if (query.includes('comments(')) return { status: 200, body: { data: this.editors(Number(variables?.after ?? 0)) } };
      if (!this.graphql) return { status: 502, body: { message: 'Bad Gateway' } };
      return { status: 200, body: { data: { viewer: { login: this.me.login.replace(/\[bot\]$/, ''), __typename: this.me.type } } } };
    }
    if (/^GET \/repos\/[^/]+\/[^/]+\/pulls\/\d+$/.test(route)) {
      return { status: 200, body: { base: { ref: 'main', repo: { private: false } } } };
    }
    if ((m = route.match(/^GET \/repos\/[^/]+\/[^/]+\/contents\/(.*)$/)) && this.canReadFiles && url.searchParams.get('ref') === 'main') {
      if (!m[1]) return { status: 200, body: [] };
      if (m[1] === '.github/CODEOWNERS' && this.codeowners !== undefined)
        return { status: 200, body: { encoding: 'base64', content: Buffer.from(this.codeowners).toString('base64') } };
    }
    if ((m = route.match(/^GET \/repos\/[^/]+\/[^/]+\/collaborators\/([^/]+)\/permission$/))) {
      const permission = this.permissions[decodeURIComponent(m[1] ?? '')] ?? 404;
      if (typeof permission === 'object') return permission;
      return typeof permission === 'number'
        ? { status: permission, body: { message: `HTTP ${permission}` } }
        : { status: 200, body: { permission, role_name: permission, user: { login: m[1] } } };
    }
    if (/^GET \/repos\/[^/]+\/[^/]+\/issues\/\d+\/comments$/.test(route)) {
      if (this.commentsError) return { status: this.commentsError, body: { message: `HTTP ${this.commentsError}` } };
      const perPage = Number(url.searchParams.get('per_page') ?? 30);
      const page = Number(url.searchParams.get('page') ?? 1);
      const sent = this.comments.slice((page - 1) * perPage, page * perPage).map(asSent);
      this.afterComments();
      return { status: 200, body: sent };
    }
    if (/^POST \/repos\/[^/]+\/[^/]+\/issues\/\d+\/comments$/.test(route)) {
      if (this.createsLeft-- <= 0) return { status: 502, body: { message: 'Bad Gateway' } };
      return { status: 201, body: asSent(this.comment(this.me, (body as { body: string }).body)) };
    }
    if ((m = route.match(/^(PATCH|DELETE) \/repos\/[^/]+\/[^/]+\/issues\/comments\/(\d+)$/))) {
      const c = this.comments.find((x) => x.id === Number(m![2]));
      if (!c) return { status: 404, body: { message: 'Not Found' } };
      if (m[1] === 'DELETE') {
        if (this.deleteError) return { status: this.deleteError, body: { message: `HTTP ${this.deleteError}` } };
        this.comments = this.comments.filter((x) => x !== c);
        return { status: 204 };
      }
      this.edit(c, (body as { body: string }).body, this.me);
      return { status: 200, body: asSent(c) };
    }
    if ((m = route.match(/^POST \/repos\/[^/]+\/[^/]+\/statuses\/(\w+)$/))) {
      const { description } = body as { description: string };
      // As GitHub answered on 2026-12-22; other characters outside ASCII are fine.
      if (/[\u{10000}-\u{10FFFF}]/u.test(description)) {
        return { status: 422, body: { message: "Validation failed: Description doesn't accept 4-byte Unicode" } };
      }
      if (description.length > 140) {
        return { status: 422, body: { message: 'Validation failed: Description is too long (maximum is 140 characters)' } };
      }
      if (this.statusError) return { status: this.statusError, body: { message: `HTTP ${this.statusError}` } };
      this.statuses.push({ sha: m[1] ?? '', ...(body as Omit<FakeGitHub['statuses'][number], 'sha'>) });
      return { status: 201, body: {} };
    }
    return { status: 404, body: { message: `Not Found: ${route}` } };
  }
}

/** Run one of the scripts with Node, in `cwd`, with only `env` (plus PATH) set. */
export async function run(script: string, env: Record<string, string>, opts: { cwd: string; args?: string[] }) {
  return new Promise<{ code: number; stdout: string; stderr: string }>((resolve) => {
    execFile(
      process.execPath,
      ['--disable-warning=ExperimentalWarning', path.join(SCRIPTS, script), ...(opts.args ?? [])],
      { cwd: opts.cwd, env: { PATH: process.env.PATH ?? '', ...env }, encoding: 'utf8' },
      (err, stdout, stderr) => resolve({ code: err ? Number(err.code ?? 1) : 0, stdout, stderr }),
    );
  });
}
