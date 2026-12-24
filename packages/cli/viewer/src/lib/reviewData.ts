// The review of the pull request, as the action wrote it into the report (packages/cli/src/review-data.ts).
// A newer action than the one that built this viewer can write it, so it is parsed. What is new to this
// viewer is left out; what it cannot understand makes the whole unreadable.

import type { ReviewData as WrittenReviewData } from '@storydiff/review-data';
import * as Result from 'effect/Result';
import * as Schema from 'effect/Schema';

/** An address the page links to or loads: never `javascript:`. */
const webAddress = Schema.String.check(Schema.isPattern(/^https?:\/\//));

const commentSchema = Schema.Struct({
  login: Schema.String,
  editedAt: Schema.Finite,
  url: webAddress,
  avatar: webAddress,
  profile: webAddress,
});

const feedbackSchema = Schema.Struct({
  comment: commentSchema,
  entry: Schema.Struct({
    story: Schema.String,
    look: Schema.String,
    verdict: Schema.Literals(['approved', 'rejected', 'comment']),
    message: Schema.optionalKey(Schema.String),
  }),
  standing: Schema.Literals(['owner', 'writer', 'not-owner', 'no-write-access', 'bot', 'story-blocked']),
  isCounting: Schema.Boolean,
  isCurrent: Schema.Boolean,
  isDeciding: Schema.Boolean,
});

const storySchema = Schema.Struct({
  key: Schema.String,
  state: Schema.Literals(['approved', 'rejected', 'pending', 'blocked']),
  rule: Schema.Literals(['owners', 'no-owners', 'unresolved-owners', 'owners-cannot-write', 'unreadable-owners', 'unusable-path']),
  owners: Schema.Struct({ users: Schema.Array(Schema.String), teams: Schema.Array(Schema.String), emails: Schema.Array(Schema.String) }),
  awaited: Schema.Array(Schema.String),
  feedback: Schema.Array(feedbackSchema),
});

const reviewDataSchema = Schema.Struct({
  build: Schema.Struct({ run: Schema.Finite, attempt: Schema.Finite, at: Schema.Finite }),
  api: webAddress,
  server: webAddress,
  repository: Schema.String,
  isPrivate: Schema.Boolean,
  pullRequest: Schema.Finite,
  /** The full sha: a review names it. */
  commit: Schema.String.check(Schema.isPattern(/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/)),
  commentId: Schema.Finite,
  decision: Schema.Struct({
    status: Schema.Literals(['success', 'failure', 'pending']),
    hasAllComments: Schema.Boolean,
    stories: Schema.Array(storySchema),
    unreadable: Schema.Array(Schema.Struct({ comment: commentSchema, reason: Schema.String })),
    unreadableLines: Schema.Array(Schema.Struct({ line: Schema.Finite, text: Schema.String })),
  }),
});

type ParsedReviewData = typeof reviewDataSchema.Type;
/** T with every optional field required and every readonly one not, at any depth. */
type Full<T> = T extends object ? { -readonly [K in keyof T]-?: Full<T[K]> } : T;
/** Compiles only while the schema takes everything the action's type allows. `never`, which readReviewData()
 *  cannot return, when the schema lacks a field of that type, an optional one too. */
type Readable<Written extends ParsedReviewData> = Full<ParsedReviewData> extends Full<Written> ? ParsedReviewData : never;
type ReviewData = Readable<WrittenReviewData>;

export type ReviewDataResult =
  | { kind: 'data'; data: ReviewData }
  /** The report has review data, but this viewer cannot read it. */
  | { kind: 'unreadable'; reason: string }
  /** The report has none: it was not made for a pull request, or nothing has written it yet. */
  | { kind: 'none' };

const parse = Schema.decodeUnknownResult(Schema.fromJsonString(reviewDataSchema), { errors: 'all' });

/** Read the text of the page's review-data element. */
export const readReviewData = (text: string): ReviewDataResult => {
  if (!text.trim()) return { kind: 'none' };
  return Result.match(parse(text), {
    onSuccess: (data): ReviewDataResult => ({ kind: 'data', data }),
    onFailure: ({ message }) => ({ kind: 'unreadable', reason: message }),
  });
};
