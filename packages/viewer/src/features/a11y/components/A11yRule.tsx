import type { A11yNode, A11yRule as Rule } from '@storydiff/report-data';
import { useSyncExternalStore, type MouseEvent } from 'react';

import { countElements } from '../../../lib/model.ts';
import { a11yFocusStore, setA11yHovered, togglePinned } from '../../../stores/a11yFocus.ts';
import { formatTarget } from '../utils/outlines.ts';

type HoverProps = { nodes: readonly A11yNode[] };

/** Pointing or focusing at an element highlights its nodes in the story. */
const getHoverHandlers = ({ nodes }: HoverProps) => ({
  onPointerEnter: () => setA11yHovered(nodes),
  onPointerLeave: () => setA11yHovered([]),
  onFocus: () => setA11yHovered(nodes),
  onBlur: () => setA11yHovered([]),
});

type NodeProps = { node: A11yNode };

/** An element of a rule: open while it is pinned, so that the details and the strong outline go together (and
 *  close together, when another one is pinned or the story changes). */
const A11yNodeDetails = ({ node }: NodeProps) => {
  const isPinned = useSyncExternalStore(a11yFocusStore.subscribe, () => a11yFocusStore.get().pinned === node);
  const handleClick = (event: MouseEvent<HTMLElement>): void => {
    // NOTE: the pin opens and closes it, not the summary's own toggle.
    event.preventDefault();
    togglePinned(node);
  };
  return (
    <details className="a11y-node" open={isPinned} data-pinned={isPinned ? '' : undefined} {...getHoverHandlers({ nodes: [node] })}>
      <summary onClick={handleClick}>
        <code className="a11y-target">{formatTarget(node)}</code>
      </summary>
      <div className="a11y-node-body">
        <p className="a11y-summary">{node.failureSummary || 'No details.'}</p>
        {node.html ? <code className="a11y-html">{node.html}</code> : null}
      </div>
    </details>
  );
};

type Props = { rule: Rule; isNew: boolean };

/** One rule axe found broken: how bad, whether it is new, the elements, and a link to learn more. */
export const A11yRule = ({ rule, isNew }: Props) => {
  const count = countElements([rule]);
  const rest = count - rule.nodes.length;
  return (
    <section className="a11y-rule" data-rule={rule.id}>
      <div className="a11y-rule-head" {...getHoverHandlers({ nodes: rule.nodes })}>
        <div className="a11y-chips">
          {rule.impact ? (
            <span className="a11y-impact" data-impact={rule.impact}>
              {rule.impact}
            </span>
          ) : null}
          {isNew ? <span className="a11y-new">New</span> : null}
          <span className="a11y-count">{`${count} element${count === 1 ? '' : 's'}`}</span>
        </div>
        <h4 className="a11y-rule-title">{rule.help}</h4>
        <a className="a11y-learn" href={rule.helpUrl} target="_blank" rel="noopener">
          Learn more
        </a>
      </div>
      {rule.nodes.map((node, n) => (
        // oxlint-disable-next-line react/no-array-index-key -- the elements of a report never change.
        <A11yNodeDetails key={n} node={node} />
      ))}
      {rest > 0 ? <p className="a11y-more">{`and ${rest} more`}</p> : null}
    </section>
  );
};
