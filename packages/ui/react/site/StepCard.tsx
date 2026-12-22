import type { ReactNode } from 'react';

import { cn } from '../cn.ts';
import { Shape } from '../Shape.tsx';

type Props = {
  number: number;
  title: string;
  badgeShape: 'threeSided' | 'fiveSided' | 'eightSided';
  children: ReactNode;
};

/** A step of the review, in an <ol>: its number on a blob of three, five or eight edges, a title and the text. */
export const StepCard = ({ number, title, badgeShape, children }: Props) => (
  <li className="rounded-xl bg-surface p-6">
    <Shape
      shape={badgeShape}
      className={cn(
        'mb-5 grid size-15 place-items-center bg-tertiary-container text-badge font-bold text-on-tertiary-container',
        // NOTE: a triangle's middle sits low, so its number moves down to look centered.
        badgeShape === 'threeSided' && 'pt-2',
      )}
    >
      {number}
    </Shape>
    <h3 className="font-heading text-title font-bold">{title}</h3>
    <p className="mt-1.5 text-card text-on-surface-variant">{children}</p>
  </li>
);
