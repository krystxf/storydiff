import { StrictMode } from 'react';
import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import { shapes } from '@storydiff/ui/shapes.ts';
import type { ReportData } from '@storydiff/report-data';
import { getStored } from '../lib/storage.ts';
import { applySeed, initViewer } from '../stores/viewer.ts';
import { App } from './App.tsx';
import { ErrorBoundary } from './ErrorBoundary.tsx';
import './styles.css';

const readData = (): ReportData => JSON.parse(document.getElementById('report-data')?.textContent ?? 'null') as ReportData;

// NOTE: Material's shapes as polygons with the same number of points, so that CSS can morph between them.
Object.entries(shapes).forEach(([name, value]) => document.documentElement.style.setProperty(`--shape-${name}`, value));
// NOTE: in another page's frame, the report lets a scroll go on to that page (app/styles.css).
if (window.top !== window.self) document.documentElement.classList.add('embedded');
const hue = getStored('hue');
if (hue) applySeed(hue);
// NOTE: a report that cannot be read says so (ErrorBoundary.tsx), rather than leaving the page blank.
let startError: unknown = null;
try {
  initViewer(readData(), location.hash);
} catch (error) {
  startError = error;
}

const root = document.getElementById('root');
// NOTE: rendered at once, as the page loads, so that the report is whole (and its keys work) by the load event.
if (root) {
  const reactRoot = createRoot(root);
  // eslint-disable-next-line @eslint-react/dom-no-flush-sync -- see the NOTE above.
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
