// shadcn/ui's Dialog (Radix), as a compound component and restyled as the report's sheets: a scrim,
// and a large rounded surface near the top of the window that rises in on the spring. Focus is
// trapped inside while it is open and goes back where it was when it closes.
import * as DialogPrimitive from '@radix-ui/react-dialog';
import { useRef, type ComponentProps } from 'react';
import { cn } from '../../lib/utils.ts';

type ContentProps = ComponentProps<typeof DialogPrimitive.Content>;

const canTakeFocus = (el: Element | null): el is HTMLElement => el instanceof HTMLElement && el.isConnected && !el.matches(':disabled') && el !== document.body;

const DialogContent = ({ className, children, onOpenAutoFocus, onCloseAutoFocus, ...props }: ContentProps) => {
  const openerRef = useRef<Element | null>(null);

  const handleOpenAutoFocus = (event: Event): void => {
    openerRef.current = document.activeElement;
    onOpenAutoFocus?.(event);
  };
  // NOTE: back to what had the focus when the dialog opened (Radix would go to a Dialog.Trigger, and these
  // dialogs open from keys and menus too). A dialog can say otherwise by preventing the default.
  const handleCloseAutoFocus = (event: Event): void => {
    onCloseAutoFocus?.(event);
    if (event.defaultPrevented) return;
    event.preventDefault();
    const opener = openerRef.current;
    openerRef.current = null;
    if (canTakeFocus(opener)) opener.focus();
  };

  return (
  <DialogPrimitive.Portal>
    <DialogPrimitive.Overlay data-slot="dialog-overlay" className="fixed inset-0 z-40 bg-scrim" />
    <DialogPrimitive.Content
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
      onCloseAutoFocus={handleCloseAutoFocus}
      {...props}
    >
      {children}
    </DialogPrimitive.Content>
  </DialogPrimitive.Portal>
  );
};

type RootProps = ComponentProps<typeof DialogPrimitive.Root>;

// NOTE: a wrapper, so that the subcomponents are not assigned onto Radix's own export.
const DialogRoot = (props: RootProps) => <DialogPrimitive.Root {...props} />;

export const Dialog = Object.assign(DialogRoot, {
  Content: DialogContent,
  Title: DialogPrimitive.Title,
  Description: DialogPrimitive.Description,
  Close: DialogPrimitive.Close,
});
