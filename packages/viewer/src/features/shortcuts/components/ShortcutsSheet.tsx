// The keyboard shortcuts, as `?` shows them: made from the shortcut registry, so it cannot go stale.
import { Fragment } from 'react';
import { Dialog } from '../../../components/ui/Dialog.tsx';
import { Kbd } from '../../../components/ui/Kbd.tsx';
import { IS_MAC } from '../../../lib/keyEvents.ts';
import { SHORTCUTS, getShortcutKeys, getShortcutSheet } from '../../../lib/shortcuts.ts';
import { getTreeFallback } from '../../../lib/treeFocus.ts';
import { useViewer } from '../../../hooks/useViewer.ts';
import { getModel, setShortcutsOpen } from '../../../stores/viewer.ts';

export const ShortcutsSheet = () => {
  const isOpen = useViewer((state) => state.isShortcutsOpen);
  const isReview = useViewer((state) => !!state.review);
  const sheet = getShortcutSheet({ isReview, isLive: !!getModel().meta.live });
  return (
    <Dialog open={isOpen} onOpenChange={setShortcutsOpen}>
      <Dialog.Content className="palette shortcuts-sheet" id="shortcuts" aria-describedby={undefined} getFallbackFocus={getTreeFallback}>
        <Dialog.Title className="px-7 pt-6 pb-1 text-[22px] font-medium">Keyboard shortcuts</Dialog.Title>
        {/* NOTE: a tab stop, so that the keys scroll the sheet when it is taller than the window. */}
        {/* eslint-disable-next-line jsx-a11y-x/no-noninteractive-tabindex -- see the NOTE above. */}
        <div className="min-h-0 flex-1 [scrollbar-width:thin] overflow-y-auto px-7 pb-6" tabIndex={0}>
          {sheet.map(({ group, ids }) => (
            <section key={group}>
              <h3 className="pt-3 pb-1.5 text-[13px] font-semibold text-primary">{group}</h3>
              <dl className="m-0 grid grid-cols-[1fr_auto] items-center gap-x-4 gap-y-1.5">
                {ids.map((id) => (
                  <Fragment key={id}>
                    <dt className="text-[14px]">{SHORTCUTS[id].label}</dt>
                    <dd className="m-0 flex justify-end gap-1">
                      {getShortcutKeys(id, { isMac: IS_MAC }).map((key) => (
                        <Kbd key={key}>{key}</Kbd>
                      ))}
                    </dd>
                  </Fragment>
                ))}
              </dl>
            </section>
          ))}
        </div>
      </Dialog.Content>
    </Dialog>
  );
};
