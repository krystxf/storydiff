import type { Meta, StoryObj } from '@storybook/react-vite';
import { useState } from 'react';

import { Command } from './Command.tsx';
import { Dialog } from './Dialog.tsx';
import { Kbd, KbdGroup } from './Kbd.tsx';

type Item = { label: string; hint?: string };

const GROUPS: readonly { heading: string; items: readonly Item[] }[] = [
  {
    heading: 'Compare',
    items: [
      { label: 'Side by side', hint: '1' },
      { label: 'Swipe', hint: '3' },
      { label: 'Overlay', hint: '4' },
    ],
  },
  {
    heading: 'Stories',
    items: [{ label: 'UI / Button › Primary', hint: 'Changed' }, { label: 'UI / Card › Default' }],
  },
];

type MenuProps = { initialQuery: string };

/** As the report puts it together: in a dialog, filtering the items itself, with a line of key hints. */
const Menu = ({ initialQuery }: MenuProps) => {
  const [query, setQuery] = useState(initialQuery);
  const groups = GROUPS.map(({ heading, items }) => ({
    heading,
    items: items.filter(({ label }) => label.toLowerCase().includes(query.toLowerCase())),
  })).filter(({ items }) => items.length > 0);
  return (
    <Dialog defaultOpen>
      <Dialog.Content aria-describedby={undefined}>
        <Dialog.Title className="sr-only">Command menu</Dialog.Title>
        <Command label="Command menu">
          <Command.Input placeholder="Type a command or find a story" value={query} onValueChange={setQuery} />
          <Command.List>
            <Command.Empty>No command or story matches.</Command.Empty>
            {groups.map(({ heading, items }) => (
              <Command.Group key={heading} heading={heading}>
                {items.map(({ label, hint }) => (
                  <Command.Item key={label} value={label}>
                    <Command.ItemShape />
                    <Command.ItemLabel>{label}</Command.ItemLabel>
                    {hint ? <Command.Shortcut>{hint}</Command.Shortcut> : null}
                  </Command.Item>
                ))}
              </Command.Group>
            ))}
          </Command.List>
        </Command>
        <Command.Footer>
          <KbdGroup>
            <Kbd>↑</Kbd>
            <Kbd>↓</Kbd>
          </KbdGroup>{' '}
          to move <Kbd>↵</Kbd> to run <Kbd>esc</Kbd> to close
        </Command.Footer>
      </Dialog.Content>
    </Dialog>
  );
};

const meta = { title: 'UI/Command', component: Menu, args: { initialQuery: '' } } satisfies Meta<typeof Menu>;
export default meta;

type Story = StoryObj<typeof meta>;

export const WithItems: Story = {};
export const Filtered: Story = { args: { initialQuery: 'ui' } };
export const Empty: Story = { args: { initialQuery: 'nothing like it' } };
