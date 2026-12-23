// Decisions that are not posted yet, in the part of a link after `&`: how they travel to a newer report of
// the same pull request. Anyone can write a link, so it is parsed, and only what the report has is kept.

import * as z from 'zod';

const draftSchema = z.object({
  /** When the build was made that the page went to: it goes to each once. */
  to: z.number(),
  approved: z.array(z.string()),
  /** The reasons of the rejections, and the comments, by look. */
  rejected: z.record(z.string(), z.string()),
  messages: z.record(z.string(), z.string()),
});
export type ReviewDraft = z.infer<typeof draftSchema>;

const PREFIX = 'review=';

/** A link's own part: the story and the mode. A story in a link is encoded, so it has no bare `&`. */
export const getPlainHash = (hash: string): string => hash.split('&', 1)[0] ?? '';

export const formatDraft = (hash: string, draft: ReviewDraft): string =>
  `${getPlainHash(hash) || '#'}&${PREFIX}${encodeURIComponent(JSON.stringify(draft))}`;

export const readDraft = (hash: string): ReviewDraft | null => {
  const part = hash.split('&').find((text) => text.startsWith(PREFIX));
  if (!part) return null;
  try {
    return draftSchema.safeParse(JSON.parse(decodeURIComponent(part.slice(PREFIX.length)))).data ?? null;
  } catch {
    return null;
  }
};

/** The draft without the looks that are not in this report: their stories have changed again. */
export const keepLooks = ({ approved, rejected, messages, ...rest }: ReviewDraft, looks: ReadonlySet<string>): ReviewDraft => {
  const keep = (byLook: Record<string, string>): Record<string, string> =>
    Object.fromEntries(Object.entries(byLook).filter(([look]) => looks.has(look)));
  return { ...rest, approved: approved.filter((look) => looks.has(look)), rejected: keep(rejected), messages: keep(messages) };
};
