// The keyboard shortcuts, as `?` shows them: made from the shortcut registry, so it cannot go stale.

import { Dialog, Kbd, KbdGroup } from '@storydiff/ui/react';
import { Fragment } from 'react';

import { useViewer } from '../../../hooks/useViewer.ts';
import { IS_MAC } from '../../../lib/keyEvents.ts';
import { SHORTCUTS, getShortcutKeys, getShortcutSheet } from '../../../lib/shortcuts.ts';
import { getTreeFallback } from '../../../lib/treeFocus.ts';
import { setShortcutsOpen } from '../../../stores/overlays.ts';
import { getModel } from '../../../stores/viewer.ts';

export const ShortcutsSheet = () => {
  const isOpen = useViewer((state) => state.isShortcutsOpen);
  const isReview = useViewer((state) => !!state.review);
  const canComment = useViewer((state) => state.review?.kind === 'comment');
  const sheet = getShortcutSheet({ isReview, canComment, isLive: !!getModel().meta.live, hasDevices: getModel().devices.length > 1 });
  return (
    <Dialog open={isOpen} onOpenChange={setShortcutsOpen}>
      <Dialog.Content className="shortcuts-sheet" id="shortcuts" aria-describedby={undefined} getFallbackFocus={getTreeFallback}>
        <Dialog.Title className="px-7 pt-6 pb-1 text-[22px] font-medium">Keyboard shortcuts</Dialog.Title>
        {/* NOTE: a tab stop, so that the keys scroll the sheet when it is taller than the window. */}
        {/* oxlint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- see the NOTE above. */}
        <div className="min-h-0 flex-1 [scrollbar-width:thin] overflow-y-auto px-7 pb-6" tabIndex={0}>
          {sheet.map(({ group, ids }) => (
            <section key={group}>
              <h3 className="pt-3 pb-1.5 text-[13px] font-semibold text-primary">{group}</h3>
              <dl className="m-0 grid grid-cols-[1fr_auto] items-center gap-x-4 gap-y-1.5">
                {ids.map((id) => (
                  <Fragment key={id}>
                    <dt className="text-[14px]">{SHORTCUTS[id].label}</dt>
                    <dd className="m-0 flex justify-end">
                      <KbdGroup>
                        {getShortcutKeys(id, { isMac: IS_MAC }).map((key) => (
                          <Kbd key={key}>{key}</Kbd>
                        ))}
                      </KbdGroup>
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
