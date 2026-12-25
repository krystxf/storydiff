// What an HTML report carries for its viewer (packages/cli/viewer): the JSON in its
// <script type="application/json" id="report-data">, written by html-report.ts, and the state the
// review server (review/server.ts) sends the page. One definition for the writer and the reader, so they
// cannot drift. The browser runs it: it imports no module of Node.

import * as Schema from 'effect/Schema';

import {
  a11yTotalsSchema,
  captureErrorSchema,
  diffStatusSchema,
  platformSchema,
  reportItemSchema,
  snapshotSchema,
  type Snapshot,
} from './report.ts';

export type { A11yNode, A11yRule, CaptureError, DiffStatus } from './report.ts';

/** An embedded screenshot: a data URI and its size in image pixels (2x the CSS size). */
const shotSchema = Schema.Struct({ src: Schema.String, w: Schema.Finite, h: Schema.Finite });
export type Shot = typeof shotSchema.Type;

/** A rendered snapshot as the report embeds it: its stylesheets are keys of ReportData.styles. */
export type SnapshotRef = Snapshot;

const { a11y, ...result } = reportItemSchema.fields;
/** One capture: a story in one theme, on one device. */
const reportDataItemSchema = Schema.Struct({
  key: result.key,
  /** The Storybook id of the story (reports from before 0.4 have none). */
  id: Schema.optionalKey(Schema.String),
  /** What the capture looks like, so that a mark or an approval ends when it changes. Absent for unchanged stories. */
  look: result.look,
  title: result.title,
  name: result.name,
  theme: result.theme,
  device: result.device,
  status: result.status,
  diffPixels: result.diffPixels,
  ratio: result.ratio,
  sizeChanged: result.sizeChanged,
  images: Schema.optionalKey(
    Schema.Struct({
      before: Schema.optionalKey(shotSchema),
      after: Schema.optionalKey(shotSchema),
      diff: Schema.optionalKey(shotSchema),
    }),
  ),
  snapshots: Schema.optionalKey(Schema.Struct({ before: Schema.optionalKey(snapshotSchema), after: Schema.optionalKey(snapshotSchema) })),
  /** null in a report whose story was not checked. */
  a11y: Schema.optionalKey(Schema.NullOr(a11y.schema)),
});
export type ReportDataItem = typeof reportDataItemSchema.Type;

const reportMetaSchema = Schema.Struct({
  label: Schema.String,
  prLabel: Schema.String,
  prUrl: Schema.String,
  sha: Schema.String,
  generated: Schema.String,
  /** What was captured (absent in the report of an action). */
  platform: Schema.optionalKey(platformSchema),
  /** The devices that the stories were captured on, in the order they were asked for (absent for the web). `scale` is
   *  screenshot pixels per point. */
  devices: Schema.optionalKey(Schema.Array(Schema.Struct({ name: Schema.String, scale: Schema.Finite }))),
  /** Why the stories have no accessibility results, when none were run. */
  a11yNote: Schema.optionalKey(Schema.String),
  /** Set by `storydiff --review`: decisions go to the CLI's local server. */
  review: Schema.optionalKey(Schema.Struct({ api: Schema.String, token: Schema.String })),
  /** Where `storydiff --review` serves the built Storybooks (base is null when it has none). */
  live: Schema.optionalKey(Schema.Struct({ head: Schema.String, base: Schema.NullOr(Schema.String) })),
});
export type ReportMeta = typeof reportMetaSchema.Type;

export const reportDataSchema = Schema.Struct({
  meta: reportMetaSchema,
  totals: Schema.Record(diffStatusSchema, Schema.Finite),
  a11yTotals: Schema.optionalKey(a11yTotalsSchema),
  items: Schema.Array(reportDataItemSchema),
  /** The captures that failed, and so are in neither items nor totals (absent when there are none). */
  errors: Schema.optionalKey(Schema.Array(captureErrorSchema)),
  /** Every distinct stylesheet of the snapshots, once, by a short hash. */
  styles: Schema.Record(Schema.String, Schema.String),
});
export type ReportData = typeof reportDataSchema.Type;

const looks = Schema.Array(Schema.String);
/** A decision on whole stories, by the looks of their captures, as the page posts it to /api/decide. null takes it back. */
export const decideRequestSchema = Schema.Union([
  Schema.Struct({ looks, decision: Schema.NullOr(Schema.Literal('approved')) }),
  Schema.Struct({ looks, decision: Schema.Literal('rejected'), reason: Schema.String }),
]);
export type DecideRequest = typeof decideRequestSchema.Type;

/** The review server's state, as GET /api/state, every POST and the SSE `state` event send it. */
export const reviewStateSchema = Schema.Struct({
  /** Goes up with every change. Answers and events can arrive out of order: a state with a lower one is older. */
  revision: Schema.Finite,
  /** Looks approved now. */
  approved: Schema.Array(Schema.String),
  /** The reason of each rejected look (a rejected story's reason is on each of its themes). */
  rejected: Schema.Record(Schema.String, Schema.String),
  /** Looks approved before at other pixels: their story changed since it was approved. */
  changedSince: Schema.Array(Schema.String),
  total: Schema.Finite,
  remaining: Schema.Finite,
  /** How the review ended: everything approved, or the reviewer submitted. */
  ended: Schema.NullOr(Schema.Literals(['approved', 'submitted'])),
});
export type ReviewState = typeof reviewStateSchema.Type;
