/* oxlint-disable typescript/no-unsafe-type-assertion */
// The ⌘K command menu: type to find a command or a story, the arrows to move, Enter to run.

import { Command, Dialog, Kbd, KbdGroup } from '@storydiff/ui/react';
import { useMemo, useState, type CSSProperties } from 'react';

import { useViewer } from '../../../hooks/useViewer.ts';
import { getTreeFallback } from '../../../lib/treeFocus.ts';
import { isOverlayOpen, setPaletteOpen } from '../../../stores/overlays.ts';
import { viewerStore, type ViewerState } from '../../../stores/viewer.ts';
import { getCommands } from '../utils/commands.ts';
import { filterCommands, groupCommands, type Command as MenuCommand } from '../utils/commandSearch.ts';

const getToneStyle = (command: MenuCommand): CSSProperties | undefined => {
  const tone = command.tone ?? (command.status ? `var(--${command.status})` : undefined);
  return tone ? ({ '--item-tone': tone } as CSSProperties) : undefined;
};

/** The state the menu's commands are made from; it does not change while the menu is open. */
const selectOpen = (state: ViewerState) => ({ isOpen: state.isPaletteOpen });

type ListProps = { query: string; onRun: (command: MenuCommand) => void };

const CommandList = ({ query, onRun }: ListProps) => {
  // NOTE: the commands are read once, when the menu opens: what they say (Show or Hide) is for that moment.
  const commands = useMemo(() => getCommands(viewerStore.get()), []);
  const groups = groupCommands(filterCommands(commands, query));
  return (
    <Command.List id="palette-list">
      <Command.Empty>No command or story matches.</Command.Empty>
      {groups.map(({ group, commands: inGroup }) => (
        <Command.Group key={`${group}:${inGroup[0]?.id}`} heading={group}>
          {inGroup.map((command) => (
            <Command.Item
              key={command.id}
              value={command.id}
              data-status={command.status}
              style={getToneStyle(command)}
              onSelect={() => onRun(command)}
            >
              <Command.ItemShape />
              <Command.ItemLabel>{command.label}</Command.ItemLabel>
              {command.hint ? <Command.Shortcut>{command.hint}</Command.Shortcut> : null}
            </Command.Item>
          ))}
        </Command.Group>
      ))}
    </Command.List>
  );
};

export const CommandMenu = () => {
  const [query, setQuery] = useState('');
  const { isOpen } = useViewer(selectOpen);

  const handleOpenChange = (isNowOpen: boolean): void => {
    setPaletteOpen(isNowOpen);
    if (!isNowOpen) setQuery('');
  };
  const handleRun = (command: MenuCommand): void => {
    handleOpenChange(false);
    command.run();
  };
  // NOTE: a command that opened a dialog of its own (Reject, Submit, the shortcuts) keeps the focus there.
  const getReturnFocus = (opener: Element | null): Element | null => (isOverlayOpen() ? null : opener);

  return (
    <Dialog open={isOpen} onOpenChange={handleOpenChange}>
      <Dialog.Content
        id="palette"
        aria-label="Command menu"
        aria-describedby={undefined}
        getReturnFocus={getReturnFocus}
        getFallbackFocus={getTreeFallback}
      >
        <Dialog.Title className="sr-only">Command menu</Dialog.Title>
        <Command label="Command menu">
          <Command.Input
            id="palette-input"
            name="storydiff-command-search"
            placeholder="Type a command or find a story"
            value={query}
            onValueChange={setQuery}
            spellCheck={false}
            autoComplete="off"
          />
          <CommandList query={query} onRun={handleRun} />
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
