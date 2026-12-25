// A review while it goes on: the decisions, saved as they are taken, and how it ends.

import crypto from 'node:crypto';

import * as Deferred from 'effect/Deferred';
import * as Effect from 'effect/Effect';

import type { ReviewState } from '../report-data.ts';
import { readApprovals, readStored, resetRejections, writeApprovals, type Approval } from './approvals.ts';
import { decideStories, groupStories, type ReviewItem, type ReviewResult } from './result.ts';

export type Ended = 'approved' | 'submitted';
/** Approve a capture, reject it with a reason, or take its decision back (null). */
export type Decision = 'approved' | { reason: string } | null;

/** The decisions, by look. */
type Decisions = { saved: Record<string, Approval>; rejected: Record<string, { reason: string; at: string }> };
/** The decisions as they would be after a request: a copy, changed by `set` and taken by `save`. */
const draft = ({ saved, rejected }: Decisions): Decisions => ({ saved: { ...saved }, rejected: { ...rejected } });
/** Decide a capture in a draft. */
function set(next: Decisions, { look, key }: ReviewItem, decision: Decision): void {
  const at = new Date().toISOString();
  delete next.saved[look];
  delete next.rejected[look];
  if (decision === 'approved') next.saved[look] = { key, at };
  else if (decision) next.rejected[look] = { reason: decision.reason, at };
}

/** Captures not approved now that were approved at other pixels before: they changed since. */
const changedSince = (items: readonly ReviewItem[], saved: Decisions['saved']): string[] => {
  const keys = new Set(Object.values(saved).map((a) => a.key));
  return items.filter((i) => !(i.look in saved) && keys.has(i.key)).map((i) => i.look);
};

/** Where a review stands with these decisions. */
export const resultOf = (items: readonly ReviewItem[], { saved, rejected }: Decisions): ReviewResult => ({
  approved: items.filter((i) => i.look in saved),
  rejected: items.flatMap((item) => {
    const rejection = rejected[item.look];
    return rejection ? [{ item, reason: rejection.reason }] : [];
  }),
  undecided: items.filter((i) => !(i.look in saved) && !(i.look in rejected)),
  stories: decideStories(
    items,
    (i) => i.look in saved,
    (i) => rejected[i.look]?.reason,
  ),
});

/**
 * Write the decisions on the captures a request changed (`touched`). The file is read again first and
 * only those captures change in it: another review on the same repository (a second terminal, a hook)
 * keeps the decisions it saved meanwhile. `run` names this review in its rejections.
 */
function writeDecisions(
  { file, items, run }: { file: string; items: readonly ReviewItem[]; run: string },
  next: Decisions,
  touched: string[],
): void {
  const stored = readStored(file);
  const approved = { ...stored.approved };
  for (const look of touched) {
    delete approved[look];
    const approval = next.saved[look];
    if (approval) approved[look] = approval;
  }
  const decided = items.filter((item) => touched.includes(item.look));
  const keys = new Set(decided.map((item) => item.key));
  const ours = decided.flatMap((item) => {
    const rejection = next.rejected[item.look];
    if (!rejection) return [];
    const { key, title, name, theme } = item;
    return [{ key, title, name, theme, reason: rejection.reason, at: rejection.at, pid: process.pid, run }];
  });
  writeApprovals(file, approved, [...stored.lastRejected.filter((r) => !keys.has(r.key)), ...ours]);
}

/** Start to decide `items` with what the approvals file has. `onChange` gets the state after every change. */
export const startSession = Effect.fnUntraced(function* (
  items: readonly ReviewItem[],
  file: string,
  onChange: (state: ReviewState) => void,
) {
  // Decisions are stored per capture (by look), so that a later change in one theme asks about its story again.
  const known = new Map(items.map((i) => [i.look, i]));
  const total = known.size;
  let now: Decisions = { saved: yield* readApprovals(file), rejected: {} };
  const run = crypto.randomBytes(6).toString('hex');
  yield* resetRejections(
    file,
    items.map((i) => i.key),
    run,
  );
  let endedWith: Ended | null = null;
  const ended = yield* Deferred.make<Ended>();

  const approvedLooks = (): string[] => [...known.keys()].filter((l) => l in now.saved);
  let revision = 0;
  const state = (): ReviewState => {
    const approved = approvedLooks();
    const reasons = Object.fromEntries(Object.entries(now.rejected).map(([look, r]) => [look, r.reason]));
    return {
      revision,
      approved,
      rejected: reasons,
      changedSince: changedSince([...known.values()], now.saved),
      total,
      remaining: total - approved.length - Object.keys(now.rejected).length,
      ended: endedWith,
    };
  };
  function changed(): void {
    revision += 1;
    onChange(state());
  }
  function end(how: Ended): void {
    if (endedWith) return;
    endedWith = how;
    changed();
    Deferred.doneUnsafe(ended, Effect.succeed(how));
  }
  /**
   * Write the decisions, then take them: when the file cannot be written (no permission, a full disk,
   * the folder removed) this throws and nothing changed, here or in the open tabs.
   */
  function save(next: Decisions, touched: string[]): void {
    writeDecisions({ file, items, run }, next, touched);
    now = next;
    changed();
    // Everything approved: nothing left to say. Anything else waits for "Submit review".
    if (total > 0 && approvedLooks().length === total) end('approved');
  }
  function decide(looks: string[], decision: Decision): void {
    const next = draft(now);
    for (const item of items) if (looks.includes(item.look)) set(next, item, decision);
    save(next, looks);
  }
  /** Approve only the stories still undecided: a rejected story stays rejected, in all its themes. */
  function approveRest(): void {
    const next = draft(now);
    const touched: string[] = [];
    for (const story of groupStories(items)) {
      if (story.items.some((i) => i.look in now.rejected)) continue;
      for (const i of story.items) {
        if (i.look in now.saved) continue;
        set(next, i, 'approved');
        touched.push(i.look);
      }
    }
    save(next, touched);
  }
  return {
    state,
    decide,
    approveRest,
    end,
    hasEnded: () => endedWith !== null,
    ended: Deferred.await(ended),
    result: () => resultOf(items, now),
  };
});
