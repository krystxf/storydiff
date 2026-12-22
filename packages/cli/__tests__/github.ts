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

export class FakeGitHub {
  url = '';
  /** Every request, in order. */
  sent: Sent[] = [];
  /** The commit statuses set, in order. */
  statuses: { sha: string; state: string; context: string; description: string; target_url?: string }[] = [];
  private server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (chunk: Buffer) => (raw += chunk.toString()));
    req.on('end', () => {
      const url = new URL(req.url ?? '/', this.url);
      const body: unknown = raw ? JSON.parse(raw) : undefined;
      this.sent.push({ method: req.method ?? '', path: url.pathname, body });
      const answer = this.answer(req.method ?? '', url, body);
      res.writeHead(answer.status, { 'content-type': 'application/json' });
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

  private answer(method: string, url: URL, body: unknown): Answer {
    const route = `${method} ${url.pathname}`;
    let m: RegExpMatchArray | null;
    if ((m = route.match(/^POST \/repos\/[^/]+\/[^/]+\/statuses\/(\w+)$/))) {
      this.statuses.push({ sha: m[1], ...(body as Omit<FakeGitHub['statuses'][number], 'sha'>) });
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
