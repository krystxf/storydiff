// The review of the pull request, as the action wrote it into the report (packages/cli/src/review-data.ts).
// A newer action than the one that built this viewer can write it, so it is parsed. What is new to this
// viewer is left out; what it cannot understand makes the whole unreadable.

import type { ReviewData as WrittenReviewData } from '@storydiff/review-data';
import * as z from 'zod';

/** An address the page links to or loads: never `javascript:`. */
const webAddress = z.url({ protocol: /^https?$/ });

const commentSchema = z.object({
  login: z.string(),
  editedAt: z.number(),
  url: webAddress,
  avatar: webAddress,
  profile: webAddress,
});

const feedbackSchema = z.object({
  comment: commentSchema,
  entry: z.object({
    story: z.string(),
    look: z.string(),
    verdict: z.enum(['approved', 'rejected', 'comment']),
    message: z.string().optional(),
  }),
  standing: z.enum(['owner', 'writer', 'not-owner', 'no-write-access', 'bot', 'story-blocked']),
  isCounting: z.boolean(),
  isCurrent: z.boolean(),
  isDeciding: z.boolean(),
});

const storySchema = z.object({
  key: z.string(),
  state: z.enum(['approved', 'rejected', 'pending', 'blocked']),
  rule: z.enum(['owners', 'no-owners', 'unresolved-owners', 'owners-cannot-write', 'unreadable-owners', 'unusable-path']),
  owners: z.object({ users: z.array(z.string()), teams: z.array(z.string()), emails: z.array(z.string()) }),
  awaited: z.array(z.string()),
  feedback: z.array(feedbackSchema),
});

const reviewDataSchema = z.object({
  build: z.object({ run: z.number(), attempt: z.number(), at: z.number() }),
  api: webAddress,
  server: webAddress,
  repository: z.string(),
  isPrivate: z.boolean(),
  pullRequest: z.number(),
  /** The full sha: a review names it. */
  commit: z.string().regex(/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/),
  commentId: z.number(),
  decision: z.object({
    status: z.enum(['success', 'failure', 'pending']),
    hasAllComments: z.boolean(),
    stories: z.array(storySchema),
    unreadable: z.array(z.object({ comment: commentSchema, reason: z.string() })),
    unreadableLines: z.array(z.object({ line: z.number(), text: z.string() })),
  }),
});

type ParsedReviewData = z.infer<typeof reviewDataSchema>;
/** T with every optional field required, at any depth. */
type Full<T> = T extends object ? { [K in keyof T]-?: Full<T[K]> } : T;
/** Compiles only while the schema takes everything the action's type allows. `never`, which readReviewData()
 *  cannot return, when the schema lacks a field of that type, an optional one too. */
type Readable<Written extends ParsedReviewData> = Full<ParsedReviewData> extends Full<Written> ? Written : never;
type ReviewData = Readable<WrittenReviewData>;

export type ReviewDataResult =
  | { kind: 'data'; data: ReviewData }
  /** The report has review data, but this viewer cannot read it. */
  | { kind: 'unreadable'; reason: string }
  /** The report has none: it was not made for a pull request, or nothing has written it yet. */
  | { kind: 'none' };

const parseJson = (text: string): unknown => {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
};

/** Read the text of the page's review-data element. */
export const readReviewData = (text: string): ReviewDataResult => {
  if (!text.trim()) return { kind: 'none' };
  const { data, error } = reviewDataSchema.safeParse(parseJson(text));
  return data ? { kind: 'data', data } : { kind: 'unreadable', reason: z.prettifyError(error) };
};
