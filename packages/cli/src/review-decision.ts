// What the review blocks on a pull request decide: who said what about each changed story, whose word
// counts, and the status. Pure, and without imports from npm or Node: the caller fetches everything.
//
// A story's path and its platform come from the pull request's own build, and so do the screenshots. So
// this trusts whoever can change that build: they can claim a path that they own themselves, or an app,
// whose stories every writer can approve.
//
// A comment that someone else edited may have said anything before, about any story, a rejection too.
// So what its author said earlier no longer counts, and every story they count for is blocked until they
// approve or reject that story anew (unless another person rejects it). It never makes the result greener.
// The same goes for a review that cannot be read: it may have been a rejection.
//
// An approval is as old as its comment, also when its author edits it: a mended typo in an old one must
// not put it above the rejection after it. A rejection is as new as the last edit.

import { parseCodeowners, type Codeowners, type Owners, type UnreadableLine } from './codeowners.ts';
import { isRepositoryPath } from './report-check.ts';
import { read, type ReviewEntry } from './review-block.ts';

type ChangedStory = {
  /** As in report.json. */
  key: string;
  /** What the story looks like now (evaluate.ts --record-looks). */
  look: string;
  /**
   * The story's file from the repository's root, in its normal form: `apps/web/src/Button.stories.tsx`.
   * The caller brings it to that form (Storybook's importPath starts with `./`, and at the folder
   * Storybook runs in). With a CODEOWNERS, nobody can approve a story whose path has another form: a
   * guess could name the wrong owners. null: the stories are of a kind that never says its file.
   */
  file: string | null;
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
  /** When an edited comment was written; absent when nobody ever edited it. */
  postedAt?: number;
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
 * - `no-owners`: nobody owns the file, or it is null, so everyone with write access;
 * - `unresolved-owners`: only teams or email addresses own it, and the workflow's token cannot tell who
 *   they are, so everyone with write access as well;
 * - `owners-cannot-write`: nobody, because none of the users named for its file has write access.
 *   Nobody takes their place: that is for CODEOWNERS on the base branch to say;
 * - `unreadable-owners`: nobody, because no line names a user for its file but one that cannot be read
 *   may have been meant to;
 * - `unusable-path`: nobody, because there is a CODEOWNERS and the path of its file is not in the form
 *   ChangedStory asks for.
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
  /**
   * Whether it is the author's verdict on the story: their latest that counts and is current, and that
   * is newer than any comment of theirs that someone else edited or whose review cannot be read.
   */
  isDeciding: boolean;
};

type StoryDecision<C extends ReviewComment> = {
  key: string;
  /**
   * `blocked`: it cannot be approved now. Either nobody's word counts, and the rule says why, or it
   * waits for the people in `awaited`.
   */
  state: 'approved' | 'rejected' | 'pending' | 'blocked';
  rule: Rule;
  owners: Owners;
  /** The people who count and have to approve or reject this story anew, because a review of theirs
   *  cannot be read or someone else edited a comment of theirs. */
  awaited: string[];
  /** Oldest first. */
  feedback: Feedback<C>[];
};

export type Decision<C extends ReviewComment> = {
  status: 'success' | 'failure' | 'pending';
  stories: StoryDecision<C>[];
  /**
   * Comments whose review block counts for nothing: it cannot be read, or someone else edited it. Not
   * here once a newer review of their author has taken their place. A comment that someone else edited is
   * here without a block too, when a story waits for its author.
   */
  unreadable: { comment: C; reason: string }[];
  /** The lines of CODEOWNERS that cannot be read, whether they concern a changed story or not. */
  unreadableLines: UnreadableLine[];
};

/** Logins are case-insensitive. */
const loginKey = (login: string): string => login.toLowerCase();

const isEditedByOther = ({ login, editor }: ReviewComment): boolean => editor !== undefined && loginKey(editor) !== loginKey(login);

const isBot = (login: string): boolean => /\[bot\]$/i.test(login);

/** Who owns the story's file, and the rule that follows from it. Without CODEOWNERS (undefined) nobody owns
 *  any file, so none has to be known. */
function ownershipOf(
  file: string | null,
  codeowners: Codeowners | undefined,
  canWrite: (login: string) => boolean,
): { rule: Rule; owners: Owners } {
  if (!codeowners || file === null) return { rule: 'no-owners', owners: { users: [], teams: [], emails: [] } };
  const { ownersOf } = codeowners;
  if (!isRepositoryPath(file)) return { rule: 'unusable-path', owners: { users: [], teams: [], emails: [] } };
  const { owners, unreadable } = ownersOf(file);
  if (owners.users.length) return { rule: owners.users.map(canWrite).includes(true) ? 'owners' : 'owners-cannot-write', owners };
  if (unreadable.length) return { rule: 'unreadable-owners', owners };
  return { rule: owners.teams.length || owners.emails.length ? 'unresolved-owners' : 'no-owners', owners };
}

/** Why nobody can approve a story under this rule; null for a rule under which somebody can. */
export const BLOCKED_BY: Record<Rule, string | null> = {
  owners: null,
  'no-owners': null,
  'unresolved-owners': null,
  'owners-cannot-write':
    'Nobody can approve it: none of the users that CODEOWNERS names for it has write access. Give one of them access, or change CODEOWNERS on the base branch, then run the workflow again.',
  'unreadable-owners':
    'Nobody can approve it: a line of CODEOWNERS that may name its owner cannot be read. Mend it on the base branch, then run the workflow again.',
  'unusable-path':
    'Nobody can approve it: storydiff could not tell which file the story is in. The log of the run that took the screenshots says why.',
};

/** Whose write access decide() has to know: the owners of the stories, and the authors of
 *  the reviews, readable or not, and of comments that someone else edited (bots never count). */
export function loginsToCheck({ stories, comments, codeowners }: Omit<ReviewInput<ReviewComment>, 'canWrite'>): string[] {
  const { ownersOf } = parseCodeowners(codeowners ?? '');
  const authors = comments
    .filter((comment) => !isBot(comment.login) && (isEditedByOther(comment) || read(comment.body).kind !== 'none'))
    .map(({ login }) => login);
  const owners = stories.flatMap(({ file }) => (file !== null && isRepositoryPath(file) ? ownersOf(file).owners.users : []));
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
  /** Everything said, by story, with its place among the comments: an approval's is where its comment was written. */
  const said = new Map<string, { comment: C; entry: ReviewEntry; place: number }[]>();
  /** The last comment of each author that may have said something else: it cannot be read, or someone else edited it. */
  const unclear = new Map<string, { login: string; place: number }>();
  const refused: { comment: C; reason: string; isReview: boolean }[] = [];
  // The sort is stable: of two comments from the same second, the later in the list is the later one.
  const ordered = comments.toSorted((a, b) => a.editedAt - b.editedAt);
  for (const [place, comment] of ordered.entries()) {
    const result = read(comment.body);
    const reason = isEditedByOther(comment)
      ? 'the comment was last edited by someone other than its author'
      : result.kind === 'unreadable' && result.reason;
    if (reason) {
      unclear.set(loginKey(comment.login), { login: comment.login, place });
      refused.push({ comment, reason, isReview: result.kind !== 'none' });
    } else if (result.kind === 'block') {
      const { postedAt } = comment;
      const postedPlace = postedAt === undefined ? place : ordered.findIndex(({ editedAt }) => editedAt >= postedAt) - 0.5;
      for (const entry of result.block.stories) {
        const one = { comment, entry, place: entry.verdict === 'approved' ? postedPlace : place };
        const about = said.get(entry.story);
        if (about) about.push(one);
        else said.set(entry.story, [one]);
      }
    }
  }

  const decided = stories.map(({ key, look, file }): StoryDecision<C> => {
    const { rule, owners } = ownershipOf(file, codeowners === undefined ? undefined : parsed, canWrite);
    const ownerKeys = new Set(owners.users.map(loginKey));
    const standingOf = (login: string): Standing => {
      if (isBot(login)) return 'bot';
      if (rule === 'unusable-path' || rule === 'unreadable-owners') return 'story-blocked';
      if (owners.users.length && !ownerKeys.has(loginKey(login))) return 'not-owner';
      if (!canWrite(login)) return 'no-write-access';
      return rule === 'owners' ? 'owner' : 'writer';
    };
    const isCountingLogin = (login: string): boolean => ['owner', 'writer'].includes(standingOf(login));
    const about = said.get(key) ?? [];
    const latest = new Map(
      about
        .filter(({ comment, entry, place }) => {
          const isVerdict = entry.look === look && entry.verdict !== 'comment';
          return isVerdict && isCountingLogin(comment.login) && place > (unclear.get(loginKey(comment.login))?.place ?? -1);
        })
        .toSorted((a, b) => a.place - b.place)
        .map((one) => [loginKey(one.comment.login), one.entry]),
    );
    const deciding = new Set(latest.values());
    const verdicts = new Set(Array.from(deciding, ({ verdict }) => verdict));
    const awaited = [...unclear.values()]
      .filter(({ login }) => isCountingLogin(login) && !latest.has(loginKey(login)))
      .map(({ login }) => login);
    return {
      key,
      state: BLOCKED_BY[rule] !== null ? 'blocked' : stateOf(verdicts, awaited.length > 0),
      rule,
      owners: rule === 'owners' ? { ...owners, users: owners.users.filter(canWrite) } : owners,
      awaited,
      feedback: about.map(({ comment, entry }) => ({
        comment,
        entry,
        standing: standingOf(comment.login),
        isCounting: isCountingLogin(comment.login),
        isCurrent: entry.look === look,
        isDeciding: deciding.has(entry),
      })),
    };
  });
  const awaited = new Set(decided.flatMap((story) => story.awaited.map(loginKey)));
  const settled = new Set(
    decided.flatMap(({ feedback }) => feedback.filter((one) => one.isDeciding).map(({ comment }) => loginKey(comment.login))),
  );
  const unreadable = refused
    .filter(({ comment, isReview }) => awaited.has(loginKey(comment.login)) || (isReview && !settled.has(loginKey(comment.login))))
    .map(({ comment, reason }) => ({ comment, reason }));
  return { status: statusOf(decided.map(({ state }) => state)), stories: decided, unreadable, unreadableLines: parsed.unreadable };
}

function stateOf(verdicts: Set<string>, isAwaiting: boolean): StoryDecision<ReviewComment>['state'] {
  if (verdicts.has('rejected')) return 'rejected';
  if (isAwaiting) return 'blocked';
  return verdicts.has('approved') ? 'approved' : 'pending';
}

function statusOf(states: StoryDecision<ReviewComment>['state'][]): Decision<ReviewComment>['status'] {
  if (states.includes('rejected')) return 'failure';
  return states.every((state) => state === 'approved') ? 'success' : 'pending';
}
