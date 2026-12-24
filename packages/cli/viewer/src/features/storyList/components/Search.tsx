import { Kbd } from '@storydiff/ui/react';
import type { ChangeEvent } from 'react';

import { Tip } from '../../../components/Tip.tsx';
import { useViewer } from '../../../hooks/useViewer.ts';
import { IS_MAC } from '../../../lib/keyEvents.ts';
import { setSearch } from '../../../stores/navigation.ts';
import { setPaletteOpen } from '../../../stores/overlays.ts';

// NOTE: the button's name says the keys it shows, so that voice control can find it by them.
const PALETTE_KEY = IS_MAC ? '⌘K' : 'Ctrl K';

const handleChange = (event: ChangeEvent<HTMLInputElement>): void => setSearch(event.target.value);
const handleOpenPalette = (): void => setPaletteOpen(true);

/** The search field, and the button that opens the command menu. */
export const Search = () => {
  const search = useViewer((state) => state.search);
  return (
    <div className="search">
      <Tip tip="Find a story" shortcut="search">
        <input
          type="search"
          id="search"
          name="storydiff-story-search"
          placeholder="Find a story"
          aria-label="Find a story"
          autoComplete="off"
          spellCheck={false}
          value={search}
          onChange={handleChange}
        />
      </Tip>
      <Tip tip="Command menu" shortcut="palette">
        <button
          type="button"
          className="kbd-button"
          id="open-palette"
          aria-label={`Open the command menu, ${PALETTE_KEY}`}
          aria-keyshortcuts={IS_MAC ? 'Meta+K' : 'Control+K'}
          onClick={handleOpenPalette}
        >
          <Kbd id="palette-key">{PALETTE_KEY}</Kbd>
        </button>
      </Tip>
    </div>
  );
};
