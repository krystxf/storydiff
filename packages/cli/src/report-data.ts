// What an HTML report carries for its viewer (packages/cli/viewer): the JSON in its
// <script type="application/json" id="report-data">, written by html-report.ts, and the state the
// review server (review/server.ts) sends the page. One definition for the writer and the reader, so they
// cannot drift. Types only: nothing here exists at run time.

import type { A11yResults, A11yTotals, CaptureDevice, CaptureError, DiffStatus, Report, Snapshot } from './lib.ts';

export type { A11yNode, A11yRule, CaptureError, DiffStatus } from './lib.ts';

/** An embedded screenshot: a data URI and its size in image pixels (2x the CSS size). */
export type Shot = {
  src: string;
  w: number;
  h: number;
};

/** A rendered snapshot as the report embeds it: its stylesheets are keys of ReportData.styles. */
export type SnapshotRef = Omit<Snapshot, 'css'> & { css: string[] };

type ReportItemA11y = {
  /** Ids of the violated rules with an element (rule + selector) that the base did not have. */
  newViolations: string[];
  /** How many violating elements the base did not have. */
  newNodes: number;
} & A11yResults;

/** One capture: a story in one theme. */
export type ReportDataItem = {
  key: string;
  /** The Storybook id of the story (reports from before 0.4 have none). */
  id?: string;
  /** What the capture looks like, so that a mark or an approval ends when it changes. Absent for unchanged stories. */
  look?: string;
  title: string;
  name: string;
  theme: string;
  status: DiffStatus;
  diffPixels?: number;
  ratio?: number;
  sizeChanged?: boolean;
  images?: { before?: Shot; after?: Shot; diff?: Shot };
  snapshots?: { before?: SnapshotRef; after?: SnapshotRef };
  /** null in a report whose story was not checked. */
  a11y?: ReportItemA11y | null;
};

export type ReportMeta = {
  label: string;
  prLabel: string;
  prUrl: string;
  sha: string;
  generated: string;
  /** Approving by comment exists: the report was made for a pull request. */
  approvals: boolean;
  /** Screenshot pixels per CSS pixel: 2 for a web Storybook, the screen's scale for a device. */
  scale: number;
  /** What was captured (absent in the report of an action). */
  platform?: Report['platform'];
  /** The device that the stories were captured on (absent for the web). */
  device?: Pick<CaptureDevice, 'name' | 'os'>;
  /** Why the stories have no accessibility results, when none were run. */
  a11yNote?: string;
  /** Set by `storydiff --review`: decisions go to the CLI's local server. */
  review?: { api: string; token: string };
  /** Where `storydiff --review` serves the built Storybooks (base is null when it has none). */
  live?: { head: string; base: string | null };
};

export type ReportData = {
  meta: ReportMeta;
  totals: Record<DiffStatus, number>;
  a11yTotals?: A11yTotals;
  items: ReportDataItem[];
  /** The captures that failed, and so are in neither items nor totals (absent when there are none). */
  errors?: CaptureError[];
  /** Every distinct stylesheet of the snapshots, once, by a short hash. */
  styles: Record<string, string>;
};

/** How a review ended: everything approved, or the reviewer submitted. */
type ReviewEnded = 'approved' | 'submitted';

/** The review server's state, as GET /api/state, every POST and the SSE `state` event send it. */
export type ReviewState = {
  /** Goes up with every change. Answers and events can arrive out of order: a state with a lower one is older. */
  revision: number;
  /** Looks approved now. */
  approved: string[];
  /** The reason of each rejected look (a rejected story's reason is on each of its themes). */
  rejected: Record<string, string>;
  /** Looks approved before at other pixels: their story changed since it was approved. */
  changedSince: string[];
  total: number;
  remaining: number;
  ended: ReviewEnded | null;
};
