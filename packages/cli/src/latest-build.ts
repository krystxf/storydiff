// Where the newest report of a pull request is: a hidden line of the action's own comment, which an open
// report asks GitHub for. evaluate.ts writes it and the page reads it, so nothing here is from npm or Node.

export type LatestBuild = {
  run: number;
  attempt: number;
  /** When it was built, in milliseconds. A run with a lower id can finish later, so this says which is newer. */
  at: number;
  /** The commit it is about, and which reviews are in it (a hash): with both the same, there is nothing to rebuild. */
  commit: string;
  review: string;
  /** The report's artifact on GitHub. */
  url: string;
};

// NOTE: `<!-{2}`: the viewer's build refuses a script with the comment's opening in it.
const LINE = /^<!-{2} storydiff-report (\{.*\}) -->$/m;

const parseJson = (text: string): unknown => {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
};

/** The address of an artifact of this repository, as actions/upload-artifact gives it, or undefined for any other. */
export const artifactUrl = (href: unknown, runsUrl: string): string | undefined =>
  typeof href === 'string' && href.startsWith(runsUrl) && /^\d+\/artifacts\/\d+$/.test(href.slice(runsUrl.length)) ? href : undefined;

/** The line for the comment. Nothing in it can end the HTML comment early. */
export const latestBuildLine = (build: LatestBuild): string =>
  `<!-- storydiff-report ${JSON.stringify(build).replaceAll('<', '\\u003c').replaceAll('>', '\\u003e')} -->`;

/** The newest build a comment names. The page goes to its address, so only an artifact of this repository will do. */
export function readLatestBuild(body: string, { server, repository }: { server: string; repository: string }): LatestBuild | null {
  const found = parseJson(LINE.exec(body)?.[1] ?? '');
  if (typeof found !== 'object' || !found || !('run' in found && 'attempt' in found && 'at' in found)) return null;
  if (!('commit' in found && 'review' in found && 'url' in found)) return null;
  const { run, attempt, at, commit, review, url } = found;
  if (typeof run !== 'number' || typeof attempt !== 'number' || typeof at !== 'number') return null;
  if (typeof commit !== 'string' || typeof review !== 'string' || typeof url !== 'string') return null;
  const home = `${server}/${repository}/actions/runs/`;
  if (!url.startsWith(home) || !/^\d+\/artifacts\/\d+$/.test(url.slice(home.length))) return null;
  return { run, attempt, at, commit, review, url };
}
