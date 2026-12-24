/* oxlint-disable typescript/no-unsafe-type-assertion */
import { Shape, ToggleGroup } from '@storydiff/ui/react';
import type { CSSProperties } from 'react';

import { Tip } from '../../../components/Tip.tsx';
import { useViewer } from '../../../hooks/useViewer.ts';
import { formatNumber } from '../../../lib/format.ts';
import { STATUSES, STATUS_LABEL, type DiffStatus } from '../../../lib/model.ts';
import { setFilterByName } from '../../../stores/navigation.ts';
import { getModel } from '../../../stores/viewer.ts';

const formatTip = (status: DiffStatus, isChosen: boolean): string =>
  isChosen ? 'Show all stories' : `Show only ${STATUS_LABEL[status].toLowerCase()} stories`;

/** The tally is the summary and the filter: the stories by result (a story's worst theme's, as its row shows).
 *  Each block is as wide as its share of the stories; the chosen one
 *  turns into a pill and its shape turns. One choice at a time, moved through with the arrow keys. */
export const Tally = () => {
  const filter = useViewer((state) => state.filter);
  const { count, storyCount } = getModel();
  const statuses = STATUSES.filter((status) => count[status] > 0);
  const value = (STATUSES as readonly string[]).includes(filter) ? filter : '';

  const handleChange = (next: string): void => setFilterByName(next || 'all');

  return (
    <ToggleGroup
      type="single"
      variant="plain"
      orientation="horizontal"
      className={filter === 'all' ? 'tally' : 'tally filtered'}
      id="tally"
      aria-label="Show stories by result"
      value={value}
      onValueChange={handleChange}
    >
      {statuses.map((status) => (
        <Tip key={status} tip={formatTip(status, filter === status)}>
          <ToggleGroup.Item
            value={status}
            data-status={status}
            style={{ '--share': String(Math.max(count[status] / storyCount, 0.12)) } as CSSProperties}
          >
            <Shape data-status={status} />
            <span className="count">{formatNumber(count[status])}</span>
            <span className="name">{STATUS_LABEL[status]}</span>
          </ToggleGroup.Item>
        </Tip>
      ))}
    </ToggleGroup>
  );
};
