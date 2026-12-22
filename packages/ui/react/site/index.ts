// @storydiff/ui/react/site: what only the website renders, so that the Storybook can show it. The report
// never gets it: it is not exported from ../index.ts, and ../../react.css leaves this folder's classes out.
export { PlatformLogo, type Logo } from './PlatformLogo.tsx';
export { PlatformTile } from './PlatformTile.tsx';
export { SegmentedNav } from './SegmentedNav.tsx';
export { StepCard } from './StepCard.tsx';
export { Terminal } from './Terminal.tsx';
