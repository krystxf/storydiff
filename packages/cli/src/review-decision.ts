// What the review blocks on a pull request decide: who said what about each changed story, whose word
// counts, and the status. Pure, and without imports from npm or Node: the caller fetches everything.
//
// A story's path comes from the pull request's own build, so its author can claim another one. That
// gains them nothing: they must themselves count for the claimed path. They may approve their own
// stories where they count, as every writer always could.

import { parseCodeowners, type Codeowners, type Owners, type UnreadableLine } from './codeowners.ts';
import { read, type ReviewEntry } from './review-block.ts';

type ChangedStory = {
  /** As in report.json. */
  key: string;
  /** What the story looks like now (evaluate.ts --record-looks). */
  look: string;
  /**
   * The story's file from the repository's root, in its normal form: `apps/web/src/Button.stories.tsx`.
   * The caller brings it to that form (Storybook's importPath starts with `./`, and at the folder
   * Storybook runs in). Nobody can approve a story whose path has another form: a guess could name
   * the wrong owners.
   */
  file: string;
};

export type ReviewComment = {
  /** The author, as the REST API names them: it gives a bot's login with `[bot]`, GraphQL does not. */
  login: string;
  /**
   * Who last edited the comment; absent when nobody ever did. Everyone with write access can edit
   * another person's comment, which keeps its author.
   */
  editor?: string;
  body: string;
  /** When the comment was written or last edited, in milliseconds. */
  editedAt: number;
};

type ReviewInput<C extends ReviewComment> = {
  stories: ChangedStory[];
  /** Every comment of the pull request: those without a review block are skipped. */
  comments: C[];
  /** The text of the base branch's CODEOWNERS; undefined when there is none. */
  codeowners: string | undefined;
  /**
   * Whether each login of loginsToCheck() has write access (canApprove). decide() throws when it needs
   * one that is missing: a rejection must not be dropped because a look-up failed.
   */
  canWrite: ReadonlyMap<string, boolean>;
};

/**
 * Whose word counts for a story:
 * - `owners`: the users CODEOWNERS names for its file;
 * - `no-owners`: nobody owns the file, so everyone with write access;
 * - `unresolved-owners`: only teams or email addresses own it, and the workflow's token cannot tell who
 *   they are, so everyone with write access as well;
 * - `owners-cannot-write`: nobody, because none of the users named for its file has write access.
 *   Nobody takes their place: that is for CODEOWNERS on the base branch to say;
 * - `unreadable-owners`: nobody, because no line names a user for its file but one that cannot be read
 *   may have been meant to;
 * - `unusable-path`: nobody, because the path of its file is not in the form ChangedStory asks for.
 */
type Rule = 'owners' | 'no-owners' | 'unresolved-owners' | 'owners-cannot-write' | 'unreadable-owners' | 'unusable-path';

/** Why an author's word counts for a story (`owner`, `writer`) or does not (the others). */
type Standing = 'owner' | 'writer' | 'not-owner' | 'no-write-access' | 'bot' | 'story-blocked';

type Feedback<C extends ReviewComment> = {
  /** The caller's own object, with whatever else it carries (avatar, link). */
  comment: C;
  entry: ReviewEntry;
  standing: Standing;
  isCounting: boolean;
  /** Whether it is about what the story looks like now. */
  isCurrent: boolean;
  /** Whether it is the author's verdict on the story: their latest that counts and is current. */
  isDeciding: boolean;
};

type StoryDecision<C extends ReviewComment> = {
  key: string;
  /** `blocked`: nobody's word counts, so it cannot be approved. The rule says why. */
  state: 'approved' | 'rejected' | 'pending' | 'blocked';
  rule: Rule;
  owners: Owners;
  /** Oldest first. */
  feedback: Feedback<C>[];
};

export type Decision<C extends ReviewComment> = {
  status: 'success' | 'failure' | 'pending';
  stories: StoryDecision<C>[];
  /** Comments whose review block counts for nothing: it cannot be read, or someone else edited it. */
  unreadable: { comment: C; reason: string }[];
  /** The lines of CODEOWNERS that cannot be read, whether they concern a changed story or not. */
  unreadableLines: UnreadableLine[];
};

/** Logins are case-insensitive. */
const loginKey = (login: string): string => login.toLowerCase();

const isBot = (login: string): boolean => /\[bot\]$/i.test(login);

/** Whether a path is in the one form CODEOWNERS patterns are matched against. */
const isRepositoryPath = (path: string): boolean => !path.includes('\\') && !path.split('/').some((name) => ['', '.', '..'].includes(name));

/** Who owns the story's file, and the rule that follows from it. */
function ownershipOf(file: string, { ownersOf }: Codeowners, canWrite: (login: string) => boolean): { rule: Rule; owners: Owners } {
  if (!isRepositoryPath(file)) return { rule: 'unusable-path', owners: { users: [], teams: [], emails: [] } };
  const { owners, unreadable } = ownersOf(file);
  if (owners.users.length) return { rule: owners.users.map(canWrite).includes(true) ? 'owners' : 'owners-cannot-write', owners };
  if (unreadable.length) return { rule: 'unreadable-owners', owners };
  return { rule: owners.teams.length || owners.emails.length ? 'unresolved-owners' : 'no-owners', owners };
}

const BLOCKING: Rule[] = ['owners-cannot-write', 'unreadable-owners', 'unusable-path'];

/** Whose write access decide() has to know: the authors of the review blocks (bots never count) and the owners of the stories. */
export function loginsToCheck({ stories, comments, codeowners }: Omit<ReviewInput<ReviewComment>, 'canWrite'>): string[] {
  const { ownersOf } = parseCodeowners(codeowners ?? '');
  const authors = comments.filter(({ login, body }) => !isBot(login) && read(body).kind === 'block').map(({ login }) => login);
  const owners = stories.filter(({ file }) => isRepositoryPath(file)).flatMap(({ file }) => ownersOf(file).owners.users);
  return [...new Map([...authors, ...owners].map((login) => [loginKey(login), login])).values()];
}

export function decide<C extends ReviewComment>({ stories, comments, codeowners, canWrite: access }: ReviewInput<C>): Decision<C> {
  const parsed = parseCodeowners(codeowners ?? '');
  const accessByKey = new Map(Array.from(access, ([login, hasAccess]) => [loginKey(login), hasAccess]));
  const canWrite = (login: string): boolean => {
    const hasAccess = accessByKey.get(loginKey(login));
    if (hasAccess === undefined) throw new Error(`the write access of ${login} is not known: look up everyone in loginsToCheck()`);
    return hasAccess;
  };
  /** Everything said, by story. */
  const said = new Map<string, { comment: C; entry: ReviewEntry }[]>();
  const unreadable: Decision<C>['unreadable'] = [];
  // The sort is stable: of two comments from the same second, the later in the list is the later one.
  for (const comment of comments.toSorted((a, b) => a.editedAt - b.editedAt)) {
    const result = read(comment.body);
    if (result.kind === 'none') continue;
    if (result.kind === 'unreadable') unreadable.push({ comment, reason: result.reason });
    else if (loginKey(comment.editor ?? comment.login) !== loginKey(comment.login)) {
      unreadable.push({ comment, reason: 'the comment was last edited by someone other than its author' });
    } else {
      for (const entry of result.block.stories) {
        const about = said.get(entry.story);
        if (about) about.push({ comment, entry });
        else said.set(entry.story, [{ comment, entry }]);
      }
    }
  }

  const decided = stories.map(({ key, look, file }): StoryDecision<C> => {
    const { rule, owners } = ownershipOf(file, parsed, canWrite);
    const ownerKeys = new Set(owners.users.map(loginKey));
    const standingOf = (login: string): Standing => {
      if (isBot(login)) return 'bot';
      if (rule === 'unusable-path' || rule === 'unreadable-owners') return 'story-blocked';
      if (owners.users.length && !ownerKeys.has(loginKey(login))) return 'not-owner';
      if (!canWrite(login)) return 'no-write-access';
      return rule === 'owners' ? 'owner' : 'writer';
    };
    const about = (said.get(key) ?? []).map(({ comment, entry }) => {
      const standing = standingOf(comment.login);
      return { comment, entry, standing, isCounting: standing === 'owner' || standing === 'writer', isCurrent: entry.look === look };
    });
    const latest = new Map(
      about
        .filter(({ entry, isCounting, isCurrent }) => isCounting && isCurrent && entry.verdict !== 'comment')
        .map((one) => [loginKey(one.comment.login), one]),
    );
    const deciding = new Set(latest.values());
    const verdicts = new Set(Array.from(deciding, ({ entry }) => entry.verdict));
    return {
      key,
      state: BLOCKING.includes(rule) ? 'blocked' : stateOf(verdicts),
      rule,
      owners,
      feedback: about.map((one) => ({ ...one, isDeciding: deciding.has(one) })),
    };
  });
  return { status: statusOf(decided.map(({ state }) => state)), stories: decided, unreadable, unreadableLines: parsed.unreadable };
}

function stateOf(verdicts: Set<string>): 'approved' | 'rejected' | 'pending' {
  if (verdicts.has('rejected')) return 'rejected';
  return verdicts.has('approved') ? 'approved' : 'pending';
}

function statusOf(states: StoryDecision<ReviewComment>['state'][]): Decision<ReviewComment>['status'] {
  if (states.includes('rejected')) return 'failure';
  return states.every((state) => state === 'approved') ? 'success' : 'pending';
}
