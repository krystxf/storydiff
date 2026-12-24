import { shapes } from '@storydiff/ui/shapes.ts';
import * as Schema from 'effect/Schema';
import { StrictMode } from 'react';
import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';

import { reportDataSchema, type ReportData } from '../../../src/report-data.ts';
import { readReviewData } from '../lib/reviewData.ts';
import { getStored } from '../lib/storage.ts';
import { initViewer } from '../stores/report.ts';
import { applySeed } from '../stores/seed.ts';
import { viewerStore } from '../stores/viewer.ts';
import { App } from './App.tsx';
import { ErrorBoundary } from './ErrorBoundary.tsx';

import './styles.css';

const readData = (): ReportData =>
  Schema.decodeSync(Schema.fromJsonString(reportDataSchema))(document.getElementById('report-data')?.textContent ?? 'null');

// NOTE: Material's shapes as polygons with the same number of points, so that CSS can morph between them.
Object.entries(shapes).forEach(([name, value]) => document.documentElement.style.setProperty(`--shape-${name}`, value));
// NOTE: in another page's frame, the report lets a scroll go on to that page (app/styles/base.css).
if (window.top !== window.self) document.documentElement.classList.add('embedded');
const hue = getStored('hue');
if (hue) applySeed(hue);
// NOTE: a report that cannot be read says so (ErrorBoundary.tsx), rather than leaving the page blank.
let startError: unknown = null;
try {
  initViewer(readData(), readReviewData(document.getElementById('review-data')?.textContent ?? ''), location.hash);
  // NOTE: the report works without it. Asked of the store, which has it for the page.
  const { reviewData } = viewerStore.get();
  if (reviewData.kind === 'unreadable') console.warn(`storydiff cannot read this report's review data:\n${reviewData.reason}`);
} catch (error) {
  startError = error;
}

const root = document.getElementById('root');
// NOTE: rendered at once, as the page loads, so that the report is whole (and its keys work) by the load event.
if (root) {
  const reactRoot = createRoot(root);
  flushSync(() =>
    reactRoot.render(
      <StrictMode>
        <ErrorBoundary error={startError}>
          <App />
        </ErrorBoundary>
      </StrictMode>,
    ),
  );
}
