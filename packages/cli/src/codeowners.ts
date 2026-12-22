// Who owns a file, by GitHub's CODEOWNERS rules. Imports nothing, as review-block.ts: the approval
// path and the report can both use it.
//
// The rules are those of GitHub's documentation
// (https://docs.github.com/en/repositories/managing-your-repositorys-settings-and-features/customizing-your-repository/about-code-owners).
// Where it is silent, they are what GitHub was recorded to do
// (https://github.com/chdsbd/codeowners-comparison): which characters can be escaped, that a line with
// `[ ]` or `***` is skipped, what an owner looks like. That recording also settles `\#`, which the
// documentation says does not work: it does.

/** Logins without the `@`, teams as `org/team`. All empty: nobody owns the file. */
export type Owners = { users: string[]; teams: string[]; emails: string[] };

type Rule = { matches: RegExp; owners: Owners };

const nobody = (): Owners => ({ users: [], teams: [], emails: [] });

/** The pattern, up to a space or a comment. A backslash escapes a space, a tab, `#`, `[`, `]` or itself. */
const PATTERN = /^((?:\\[ \t#[\]\\]|[^ \t#[\]\\])+)(?=[ \t#]|$)(.*)$/s;

/** One path segment as a regular expression: `*` and `?` stay inside the segment. */
const segmentOf = (segment: string): string =>
  segment.replace(/\\(.)|\*+|\?|[.+^${}()|]/gs, (found, escaped?: string) => {
    if (escaped) return /[ \t#]/.test(escaped) ? escaped : found;
    if (found.startsWith('*')) return '[^/]*';
    return found === '?' ? '[^/]' : `\\${found}`;
  });

function matcherOf(pattern: string): RegExp {
  const segments = pattern.split('/');
  // A slash at the start or in the middle ties the pattern to the root; otherwise it matches at any depth.
  if (segments[0] === '') segments.shift();
  else if (segments.length === 1 || (segments.length === 2 && segments[1] === '')) segments.unshift('**');
  const last = segments.pop() ?? '';
  // `**` stands for any number of directories, none included.
  const directories = segments.map((segment) => (segment === '**' ? '(?:.+/)?' : `${segmentOf(segment)}/`)).join('');
  return new RegExp(`^${directories}${lastOf(last, pattern.includes('/'))}$`, 'su');
}

function lastOf(segment: string, isAnchored: boolean): string {
  // `dir/` and `dir/**` own everything inside.
  if (segment === '' || segment === '**') return '.+';
  // `docs/*` owns the files of docs/, not those further down (a `*` alone owns everything).
  // Any other name can be a directory, and owns what is in it.
  return segment === '*' && isAnchored ? '[^/]+' : `${segmentOf(segment)}(?:/.*)?`;
}

/** The owners a line names, or undefined when one of them cannot be an owner. */
function ownersOf(words: string[]): Owners | undefined {
  const owners = nobody();
  for (const word of words) {
    if (/^@[\w-]+$/.test(word)) owners.users.push(word.slice(1));
    else if (/^@[\w-]+\/[\w.-]+$/.test(word)) owners.teams.push(word.slice(1));
    else if (/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(word)) owners.emails.push(word);
    else return undefined;
  }
  return owners;
}

/** The rule of a line; none for an empty line, a comment, and a line GitHub skips for its syntax. */
function ruleOf(line: string): Rule[] {
  const [, pattern, rest = ''] = PATTERN.exec(line.replace(/^[ \t]+/, '')) ?? [];
  if (!pattern || pattern === '/' || pattern.startsWith('!') || pattern.includes('***')) return [];
  const owners = ownersOf(
    rest
      .replace(/#.*$/s, '')
      .split(/[ \t]+/)
      .filter(Boolean),
  );
  return owners ? [{ matches: matcherOf(pattern), owners }] : [];
}

/** Parses the text of a CODEOWNERS file; the result gives the owners of a file, by its path from the repository's root (`src/a.ts`). */
export function parseCodeowners(text: string): (path: string) => Owners {
  const rules = text.split(/\r?\n/).flatMap(ruleOf);
  // The last match wins, also when it names nobody.
  return (path) => rules.findLast((rule) => rule.matches.test(path))?.owners ?? nobody();
}
