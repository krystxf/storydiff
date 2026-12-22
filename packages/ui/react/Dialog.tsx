// shadcn/ui's Dialog (Radix), as a compound component and restyled as the report's sheets: a scrim,
// and a large rounded surface near the top of the window that rises in on the spring. Focus is
// trapped inside while it is open and goes back where it was, at once, when it closes.

import { Dialog as DialogPrimitive } from 'radix-ui';
import { useEffect, useRef, type ComponentProps } from 'react';

import { cn } from './cn.ts';

type ContentProps = Omit<ComponentProps<typeof DialogPrimitive.Content>, 'onCloseAutoFocus'> & {
  /** Where the focus goes when the dialog closes; by default, what had it when the dialog opened. Null leaves it. */
  getReturnFocus?: (opener: Element | null) => Element | null;
  /** For an opener that can be gone from the page by the time the dialog closes. Called as the dialog opens, with the
   *  opener still in its place; what it returns is asked, when the opener cannot take the focus, for what does. */
  getFallbackFocus?: (opener: Element | null) => () => HTMLElement | null;
};

const canTakeFocus = (el: Element | null): el is HTMLElement =>
  el instanceof HTMLElement && el.isConnected && !el.matches(':disabled') && el !== document.body;

/** Runs `onClose` when the dialog's content goes. As a child of Radix's focus trap, its cleanup runs after the trap
 *  has let go, so the focus can go back at once (Radix's own return waits for a timer). */
const CloseWatcher = ({ onClose }: { onClose: () => void }) => {
  const onCloseRef = useRef(onClose);
  useEffect(() => {
    onCloseRef.current = onClose;
  });
  useEffect(() => () => onCloseRef.current(), []);
  return null;
};

const DialogContent = ({ className, children, onOpenAutoFocus, getReturnFocus, getFallbackFocus, ...props }: ContentProps) => {
  const contentRef = useRef<HTMLDivElement>(null);
  const openerRef = useRef<Element | null>(null);
  const findFallbackRef = useRef<(() => HTMLElement | null) | null>(null);

  const handleOpenAutoFocus = (event: Event): void => {
    openerRef.current = document.activeElement;
    findFallbackRef.current = getFallbackFocus?.(document.activeElement) ?? null;
    onOpenAutoFocus?.(event);
  };
  const returnFocus = (): void => {
    // NOTE: StrictMode's rehearsal unmounts and mounts again with the content still in the page: not a close.
    if (contentRef.current?.isConnected) return;
    const [opener, findFallback] = [openerRef.current, findFallbackRef.current];
    openerRef.current = null;
    findFallbackRef.current = null;
    const target = getReturnFocus ? getReturnFocus(opener) : opener;
    if (canTakeFocus(target)) target.focus();
    else if (target && target === opener) findFallback?.()?.focus({ preventScroll: true });
  };

  return (
    <DialogPrimitive.Portal>
      <DialogPrimitive.Overlay data-slot="dialog-overlay" className="fixed inset-0 z-40 bg-scrim" />
      <DialogPrimitive.Content
        ref={contentRef}
        data-slot="dialog-content"
        className={cn(
          // NOTE: placed as the modal <dialog> it replaces was: 11vh from the top, centred, at most the window less 2em and 6px.
          'fixed inset-x-0 top-[11vh] z-40 mx-auto flex flex-col overflow-hidden outline-none',
          'max-h-[min(520px,calc(100vh-96px))] w-[min(600px,calc(100vw-32px))] max-w-[calc(100%-2em-6px)]',
          'rounded-xl bg-surface-high text-on-surface',
          'shadow-[0_8px_12px_6px_oklch(0%_0_0/12%),0_4px_4px_oklch(0%_0_0/20%)]',
          'motion-safe:animate-[rise_0.45s_var(--spring)]',
          // NOTE: closes at once, even during its entrance (Radix would wait for the animation to end).
          'data-[state=closed]:animate-none',
          className,
        )}
        onOpenAutoFocus={handleOpenAutoFocus}
        // NOTE: CloseWatcher has given the focus back already.
        onCloseAutoFocus={(event) => event.preventDefault()}
        {...props}
      >
        <CloseWatcher onClose={returnFocus} />
        {children}
      </DialogPrimitive.Content>
    </DialogPrimitive.Portal>
  );
};

type RootProps = ComponentProps<typeof DialogPrimitive.Root>;

// NOTE: a wrapper, so that the subcomponents are not assigned onto Radix's own export.
const DialogRoot = (props: RootProps) => <DialogPrimitive.Root {...props} />;

const DialogTitle = (props: ComponentProps<typeof DialogPrimitive.Title>) => <DialogPrimitive.Title data-slot="dialog-title" {...props} />;
const DialogDescription = (props: ComponentProps<typeof DialogPrimitive.Description>) => (
  <DialogPrimitive.Description data-slot="dialog-description" {...props} />
);
const DialogClose = (props: ComponentProps<typeof DialogPrimitive.Close>) => <DialogPrimitive.Close data-slot="dialog-close" {...props} />;

export const Dialog = Object.assign(DialogRoot, {
  Content: DialogContent,
  Title: DialogTitle,
  Description: DialogDescription,
  Close: DialogClose,
});
