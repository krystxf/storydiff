// The accessibility results of the open story, in a panel next to the stage (a sheet over it on a
// small screen): axe's for a web story, storydiff's own checks for a React Native one. Pointing at
// an issue outlines its element: in the rendered frame that shows the head version (web), or as a
// box over the screenshot (React Native).

import type { A11yRule as Rule } from '@storydiff/report-data';
import { CrossIcon, IconButton } from '@storydiff/ui/react';
import { useLayoutEffect, useRef } from 'react';

import { Tip } from '../../../components/Tip.tsx';
import { useViewer } from '../../../hooks/useViewer.ts';
import { formatIssuesText } from '../../../lib/format.ts';
import { countElements, getIssueCount, type Item } from '../../../lib/model.ts';
import { getCurrent, isLive } from '../../../stores/selectors.ts';
import { getModel, type ViewerState } from '../../../stores/viewer.ts';
import { setA11yOpen } from '../../../stores/viewSwitches.ts';
import { useOutlines } from '../hooks/useOutlines.ts';
import { A11yRule } from './A11yRule.tsx';

const IMPACTS = ['critical', 'serious', 'moderate', 'minor'] as const;
const getImpactRank = (rule: Rule): number => {
  const rank = IMPACTS.findIndex((impact) => impact === rule.impact);
  return rank < 0 ? IMPACTS.length : rank;
};
const sortByImpact = (rules: readonly Rule[]): Rule[] => [...rules].sort((a, b) => getImpactRank(a) - getImpactRank(b));

/** Who checked: axe on the web, storydiff's own checks for stories on a device. */
const getChecker = (item: Item) =>
  item.device
    ? { found: 'No issues found', none: 'No accessibility issues found', undecided: 'The checks could not decide these automatically.' }
    : {
        found: 'axe found no issues',
        none: 'No accessibility issues found by axe',
        undecided: 'axe could not decide these automatically.',
      };

/** Why a story on a device was not checked. */
const getNote = (item: Item) => (item.device ? getModel().meta.a11yNote : undefined);

const formatSub = (item: Item): string => {
  if (!item.a11y) return getNote(item) ? 'Not checked' : '';
  return getIssueCount(item) ? formatIssuesText(item) : getChecker(item).found;
};

const selectPanel = (state: ViewerState) => {
  const item = getCurrent(state);
  return { item, isOpen: state.isA11yOpen && !!item, isLive: isLive(state, item) };
};
const handleClose = (): void => setA11yOpen(false);

type BodyProps = { item: Item; isLive: boolean };

const A11yBody = ({ item, isLive: isLiveOn }: BodyProps) => {
  const results = item.a11y;
  const checker = getChecker(item);
  const note = getNote(item);
  return (
    <>
      {isLiveOn ? (
        <p className="a11y-note a11y-live-note">Elements are outlined on the snapshots only. Press L to leave the interactive stories.</p>
      ) : null}
      {!results ? (
        <div className="a11y-empty">
          <p>Accessibility was not checked for this story</p>
          {note ? <p className="a11y-note">{note}</p> : null}
        </div>
      ) : null}
      {results && !results.violations.length ? (
        <div className="a11y-empty">
          <strong>{checker.none}</strong>
          <p>Automated checks catch only some issues, so a manual check is still worth it.</p>
        </div>
      ) : null}
      {results
        ? sortByImpact(results.violations).map((rule) => (
            <A11yRule key={rule.id} rule={rule} isNew={results.newViolations.includes(rule.id)} />
          ))
        : null}
      {results?.incomplete.length ? (
        <details className="a11y-review">
          <summary>{`Needs review (${countElements(results.incomplete)})`}</summary>
          <p className="a11y-note">{checker.undecided}</p>
          {results.incomplete.map((rule) => (
            <A11yRule key={rule.id} rule={rule} isNew={false} />
          ))}
        </details>
      ) : null}
    </>
  );
};

export const A11yPanel = () => {
  const bodyRef = useRef<HTMLDivElement>(null);
  const { item, isOpen, isLive: isLiveOn } = useViewer(selectPanel);
  useOutlines();
  // NOTE: another story, or the panel just opened: its list starts at the top.
  useLayoutEffect(() => {
    if (bodyRef.current) bodyRef.current.scrollTop = 0;
  }, [item, isOpen, isLiveOn]);
  return (
    <aside className="a11y-panel" id="a11y-panel" aria-label="Accessibility" hidden={!isOpen}>
      <header className="a11y-head">
        <div>
          <h3>Accessibility</h3>
          <p className="a11y-sub" id="a11y-sub">
            {item ? formatSub(item) : ''}
          </p>
        </div>
        <Tip tip="Close" shortcut="a11y">
          <IconButton id="a11y-close" aria-label="Close the accessibility panel" onClick={handleClose}>
            <CrossIcon />
          </IconButton>
        </Tip>
      </header>
      <div className="a11y-body" id="a11y-body" ref={bodyRef}>
        {isOpen && item ? <A11yBody key={`${item.key}|${isLiveOn}`} item={item} isLive={isLiveOn} /> : null}
      </div>
    </aside>
  );
};
