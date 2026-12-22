import type { Meta, StoryObj } from '@storybook/react-vite';

import * as Icons from './Icons.tsx';

const meta = { title: 'UI/Icons' } satisfies Meta;
export default meta;

/** The icons are bare paths: their size and stroke come from where they are used. */
export const Grid: StoryObj<typeof meta> = {
  render: () => (
    <ul className="grid grid-cols-[repeat(auto-fill,minmax(120px,1fr))] gap-4">
      {Object.entries(Icons).map(([name, Icon]) => (
        <li key={name} className="grid justify-items-center gap-2 rounded-md bg-surface-high p-4">
          <Icon className="size-5 fill-none stroke-current stroke-[1.8] [stroke-linecap:round] [stroke-linejoin:round]" />
          {name.replace(/Icon$/, '')}
        </li>
      ))}
    </ul>
  ),
};
