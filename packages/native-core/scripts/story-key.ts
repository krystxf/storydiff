// What a story is called in file names and report keys. No dependencies.
import { createHash } from 'node:crypto';

/** Filesystem/URL-safe slug. */
export function safe(s: string): string {
  return String(s).replace(/[^a-zA-Z0-9._-]/g, '-');
}

/**
 * A story id as file names and report keys carry it: an id that safe() changes gets a short hash of
 * itself, or `ボタン--primary` and `カード--primary` would both be `-----primary`. One that is too long
 * for a file name is cut, with the same hash. A copy of safeId() in packages/cli/src/lib.ts, which
 * these scripts cannot import; a test there compares the two.
 */
export function safeId(id: string): string {
  const slug = safe(id);
  const short = slug.length > 200 ? slug.slice(0, 180) : slug;
  return short === id ? id : `${short}_${createHash('sha256').update(id).digest('hex').slice(0, 8)}`;
}

/** The report key of a story on a platform in one theme: `<platform>__<safeId>__<theme>`. */
export const storyKey = (platform: string, id: string, theme: string): string => `${platform}__${safeId(id)}__${safe(theme)}`;
