// What the captures and the diff write down, and who reads it back: manifest.json (one line per screenshot),
// a story's snapshot, and report.json. One schema for each, and the types come from them.
//
// The report's page (packages/cli/viewer) reads parts of these too: from npm only effect here, and nothing of Node.

import * as Schema from 'effect/Schema';

/** What was captured: a web Storybook in Chromium, or on a device React Native stories or those of an app. */
export const platformSchema = Schema.Literals(['web', 'react-native', 'ios', 'android']);
export type Platform = typeof platformSchema.Type;

const story = {
  id: Schema.String,
  title: Schema.String,
  name: Schema.String,
  theme: Schema.String,
  /** The name of the device it was captured on, one of the report's `devices` (absent for the web). */
  device: Schema.optionalKey(Schema.String),
};

const a11yNodeSchema = Schema.Struct({
  /** axe's selector path: one entry per frame, an array for an element inside a shadow root. A React
   *  Native story's: one entry, the element's path from the story root with its text or name. */
  target: Schema.Array(Schema.Union([Schema.String, Schema.Array(Schema.String)])),
  html: Schema.String,
  failureSummary: Schema.String,
  /** Where the element is on the screenshot, in its pixels: React Native results only (there is no
   *  DOM snapshot to find the element in, so the report outlines this rectangle). */
  rect: Schema.optionalKey(Schema.Struct({ x: Schema.Finite, y: Schema.Finite, width: Schema.Finite, height: Schema.Finite })),
});
export type A11yNode = typeof a11yNodeSchema.Type;

const a11yRuleSchema = Schema.Struct({
  id: Schema.String,
  impact: Schema.NullOr(Schema.String),
  help: Schema.String,
  helpUrl: Schema.String,
  nodes: Schema.Array(a11yNodeSchema),
  /** A rule with more elements than `nodes` lists (20): the target of every one (a React Native rule's: its `target[0]`). */
  allTargets: Schema.optionalKey(Schema.Array(Schema.Union([Schema.String, a11yNodeSchema.fields.target]))),
});
export type A11yRule = typeof a11yRuleSchema.Type;

const a11yResults = {
  violations: Schema.Array(a11yRuleSchema),
  /** "Needs review": axe could not decide. */
  incomplete: Schema.Array(a11yRuleSchema),
};
const a11yResultsSchema = Schema.Struct(a11yResults);
export type A11yResults = typeof a11yResultsSchema.Type;

export const manifestEntrySchema = Schema.Struct({
  ...story,
  /** The screenshot. */
  file: Schema.NullOr(Schema.String),
  /** The file that defines the story (storyFiles()), when one is known. */
  storyFile: Schema.optionalKey(Schema.String),
  /** The static snapshot of the rendered story (<basename>.snapshot.json), when one was saved. */
  snapshot: Schema.optionalKey(Schema.String),
  /** What axe-core found in the story (absent when it was not checked or axe failed). */
  a11y: Schema.optionalKey(a11yResultsSchema),
  /** Why there is no screenshot, or why it shows Storybook's error screen instead of the story. */
  error: Schema.optionalKey(Schema.String),
  /** Set when the story was captured before it had loaded: what it waited for. */
  unsettled: Schema.optionalKey(Schema.String),
});
export type ManifestEntry = typeof manifestEntrySchema.Type;
export const manifestSchema = Schema.Array(manifestEntrySchema);

/** What capture.ts saves for the report's "Rendered" view. */
export const snapshotSchema = Schema.Struct({
  html: Schema.String,
  /** One CSS text block per stylesheet, in document order, with fonts and images inlined. */
  css: Schema.Array(Schema.String),
  htmlAttrs: Schema.Record(Schema.String, Schema.String),
  bodyAttrs: Schema.Record(Schema.String, Schema.String),
  /** CSS pixels (the PNG is 2x). */
  w: Schema.Finite,
  h: Schema.Finite,
  /** Where on its page the screenshot starts, and the size of the window the page was in. */
  page: Schema.Struct({ x: Schema.Finite, y: Schema.Finite, w: Schema.Finite, h: Schema.Finite }),
});
export type Snapshot = typeof snapshotSchema.Type;

export const diffStatusSchema = Schema.Literals(['changed', 'added', 'removed', 'unchanged']);
export type DiffStatus = typeof diffStatusSchema.Type;

/** File names, next to report.json. */
const diffImagesSchema = Schema.Struct({
  before: Schema.optionalKey(Schema.String),
  after: Schema.optionalKey(Schema.String),
  diff: Schema.optionalKey(Schema.String),
});
export type DiffImages = typeof diffImagesSchema.Type;

export const reportItemSchema = Schema.Struct({
  ...story,
  key: Schema.String,
  /** In a report of several jobs (merge-reports.ts), which has none of its own. */
  platform: Schema.optionalKey(platformSchema),
  status: diffStatusSchema,
  /**
   * The file that defines the story, from the repository's root: `apps/web/src/Button.stories.tsx`. The
   * base's, for a story that the base has: the head's index cannot change it. The workflow of the pull
   * request and the code it runs can, as they can change all of this report. null when it is not known; reports of older versions have none.
   */
  file: Schema.optionalKey(Schema.NullOr(Schema.String)),
  /** What a changed story looks like (evaluate.ts --record-looks, which only the action runs). */
  look: Schema.optionalKey(Schema.String),
  diffPixels: Schema.optionalKey(Schema.Finite),
  ratio: Schema.optionalKey(Schema.Finite),
  sizeChanged: Schema.optionalKey(Schema.Boolean),
  images: Schema.optionalKey(diffImagesSchema),
  snapshots: Schema.optionalKey(Schema.Struct({ before: Schema.optionalKey(Schema.String), after: Schema.optionalKey(Schema.String) })),
  /** From the head capture (the base one for a removed story). */
  a11y: Schema.optionalKey(
    Schema.Struct({
      ...a11yResults,
      /** Ids of the violated rules with an element (rule + selector) that the base did not have. */
      newViolations: Schema.Array(Schema.String),
      /** How many violating elements the base did not have (a rule can be old with a new element). */
      newNodes: Schema.Finite,
    }),
  ),
});
export type ReportItem = typeof reportItemSchema.Type;

export const a11yTotalsSchema = Schema.Struct({
  /** Stories (a story and theme each) with at least one violation. */
  stories: Schema.Finite,
  /** Violating elements in all. */
  violations: Schema.Finite,
  /** Violating elements that the base did not have. */
  new: Schema.Finite,
});
export type A11yTotals = typeof a11yTotalsSchema.Type;

/** A device that stories were captured on. Its name is its own in the report. */
const captureDeviceSchema = Schema.Struct({
  name: Schema.String,
  /** "iOS 26.5", "Android 16" */
  os: Schema.String,
  /** A simulator's UDID, an Android emulator's adb serial. */
  udid: Schema.String,
  /** Screenshot pixels per point. */
  scale: Schema.Finite,
});

/** A story (in one theme, on one device) whose capture failed on one side or both: it cannot be compared. */
export const captureErrorSchema = Schema.Struct({
  ...story,
  key: Schema.String,
  side: Schema.Literals(['base', 'head', 'both']),
  /** Why (the head's reason when both failed). */
  error: Schema.String,
});
export type CaptureError = typeof captureErrorSchema.Type;

/** What was captured, and on what: the CLI tells it to diff.ts, which adds it to the report. */
export const captureInfoSchema = Schema.Struct({
  /** Absent when diff.ts runs without the CLI, as for the website's sample report. */
  platform: Schema.optionalKey(platformSchema),
  devices: Schema.optionalKey(Schema.Array(captureDeviceSchema)),
  /** Why the stories have no accessibility results (a run on a device that could not check them). */
  a11yNote: Schema.optionalKey(Schema.String),
  /** The lockfiles that are not the same at the base, when it was built with the head's packages all the same. */
  changedLockfiles: Schema.optionalKey(Schema.Array(Schema.String)),
});
export type CaptureInfo = typeof captureInfoSchema.Type;

export const reportSchema = Schema.Struct({
  ...captureInfoSchema.fields,
  /** Workflow artifact URL of the standalone HTML report, when it was uploaded. */
  htmlReportUrl: Schema.optionalKey(Schema.String),
  totals: Schema.Record(diffStatusSchema, Schema.Finite),
  a11yTotals: Schema.optionalKey(a11yTotalsSchema),
  items: Schema.Array(reportItemSchema),
  /** Stories that could not be captured, kept out of items and totals (absent when there are none). */
  errors: Schema.optionalKey(Schema.Array(captureErrorSchema)),
  minPixels: Schema.Finite,
  threshold: Schema.Finite,
});
export type Report = typeof reportSchema.Type;
