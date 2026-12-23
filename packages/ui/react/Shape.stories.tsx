/* oxlint-disable typescript/no-unsafe-type-assertion */
import type { Meta, StoryObj } from '@storybook/react-vite';
import type { CSSProperties } from 'react';

import { shapes, type ShapeName } from '../shapes.ts';
import { Shape } from './Shape.tsx';

const NAMES = Object.keys(shapes) as ShapeName[];

const meta = {
  title: 'UI/Shape',
  component: Shape,
  args: { shape: 'cookie', className: 'block size-24 bg-primary' },
  argTypes: { shape: { control: 'select', options: NAMES } },
} satisfies Meta<typeof Shape>;
export default meta;

type Story = StoryObj<typeof meta>;

export const Named: Story = {};

export const EveryShape: Story = {
  render: () => (
    <ul className="grid grid-cols-3 gap-6">
      {NAMES.map((name) => (
        <li key={name} className="grid justify-items-center gap-2">
          <Shape shape={name} className="block size-20 bg-primary" />
          {name}
        </li>
      ))}
    </ul>
  ),
};

export const Sizes: Story = {
  render: () => (
    <div className="flex items-end gap-4">
      <Shape shape="burst" className="block size-3.5 bg-primary" />
      <Shape shape="burst" className="block size-6.5 bg-primary" />
      <Shape shape="burst" className="block size-15 bg-primary" />
      <Shape shape="burst" className="block size-28 bg-primary" />
    </div>
  ),
};

/** Around something: the number of a step, a logo. */
export const WithContent: Story = {
  args: {
    shape: 'fiveSided',
    className: 'grid size-15 place-items-center bg-tertiary-container text-badge font-bold text-on-tertiary-container',
    children: '2',
  },
};

/** Point at it: the cookie springs into a clover and turns. */
export const Morph: Story = {
  args: { isMorphing: true, className: 'block size-24 bg-primary hover:rotate-90 hover:clip-clover' },
};

const TONES: readonly { name: string; style: CSSProperties }[] = [
  { name: 'changed', style: { '--shape': 'var(--shape-burst)', '--tone': 'var(--changed)' } as CSSProperties },
  { name: 'added', style: { '--shape': 'var(--shape-clover)', '--tone': 'var(--added)' } as CSSProperties },
  { name: 'removed', style: { '--shape': 'var(--shape-square)', '--tone': 'var(--removed)' } as CSSProperties },
  { name: 'unchanged', style: { '--shape': 'var(--shape-circle)', '--tone': 'var(--unchanged)' } as CSSProperties },
];

/** Without a name it takes the shape, size and tone its context sets, as the report's results do. */
export const FromContext: Story = {
  render: () => (
    <ul className="grid gap-2">
      {TONES.map(({ name, style }) => (
        <li key={name} className="flex items-center gap-2.5" style={{ ...style, '--size': '16px' } as CSSProperties}>
          <Shape />
          {name}
        </li>
      ))}
    </ul>
  ),
};
