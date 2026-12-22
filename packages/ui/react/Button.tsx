// shadcn/ui's Button, restyled: a pill that tightens when pressed. IconButton and ButtonLink are its
// other two sizes, each on the element it needs.

import { cva, type VariantProps } from 'class-variance-authority';
import { Slot } from 'radix-ui';
import type { ComponentProps } from 'react';

import { cn } from './cn.ts';

// NOTE: text-button and icon-button have no style: the report's stylesheet restyles the buttons by these names. They go
// when it is converted to utilities.
export const buttonVariants = cva('', {
  variants: {
    /** primary: the one thing to do; secondary: the others; surface: a tool, quieter than both. */
    variant: {
      primary: 'bg-primary text-on-primary',
      secondary: 'bg-secondary-container text-on-secondary-container',
      surface: 'bg-surface-high hover-enabled:bg-surface-highest',
    },
    /** default: a label, and an icon or a Kbd beside it; icon: only an icon; page: a link in a page's text size. */
    size: {
      default: cn(
        'text-button h-10 border-0 px-4.5 py-0 font-semibold whitespace-nowrap',
        'rounded-lg active:rounded-[10px] data-held:rounded-[10px]',
        'disabled:cursor-default disabled:opacity-50',
        'motion-safe:transition-pill',
      ),
      icon: cn(
        'icon-button inline-grid size-11 place-items-center border-0 p-0',
        'rounded-[14px] hover-enabled:rounded-[22px] active-enabled:rounded-sm',
        'disabled:cursor-default disabled:opacity-38 aria-disabled:cursor-default aria-disabled:opacity-38',
        '[&_svg]:size-5 [&_svg]:line-icon',
        'motion-safe:transition-pill',
      ),
      page: cn(
        'inline-flex h-14 items-center px-7 text-body font-semibold',
        'rounded-xl hover:rounded-[18px] active:rounded-[10px]',
        'motion-safe:transition-morph',
      ),
    },
  },
  compoundVariants: [
    { variant: 'primary', size: 'default', class: 'hover-enabled:bg-primary-hover' },
    { variant: 'secondary', size: 'default', class: 'hover-any:bg-secondary-container-hover' },
  ],
  defaultVariants: { variant: 'secondary', size: 'default' },
});

type Variants = VariantProps<typeof buttonVariants>;
type ButtonProps = ComponentProps<'button'> &
  Pick<Variants, 'variant'> & {
    /** page is for links, and has no look for a disabled button. Only an icon is an IconButton, which asks for a name. */
    size?: Exclude<Variants['size'], 'icon'>;
    /** Draws its only child as the button, in place of a <button>. */
    asChild?: boolean;
  };

/** A button with a label. `data-held` draws it pressed by something else than the pointer: a key held down. */
export const Button = ({ variant = 'secondary', size = 'default', asChild = false, className, ...props }: ButtonProps) => {
  const Comp = asChild ? Slot.Root : 'button';
  return (
    <Comp
      data-slot="button"
      data-variant={variant}
      data-size={size}
      type={asChild ? undefined : 'button'}
      className={cn(buttonVariants({ variant, size }), className)}
      {...props}
    />
  );
};

/** Its icon is all there is to see, so it needs a name. */
type IconButtonProps = ComponentProps<'button'> & { 'aria-label': string };

/** A button with only an icon: a rounded square that rounds off under the pointer and tightens when pressed. */
export const IconButton = ({ className, ...props }: IconButtonProps) => (
  <button
    data-slot="button"
    data-variant="surface"
    data-size="icon"
    type="button"
    className={cn(buttonVariants({ variant: 'surface', size: 'icon' }), className)}
    {...props}
  />
);

type ButtonLinkProps = ComponentProps<'a'> & Pick<ButtonProps, 'variant'> & { href: string };

/** A link drawn as a button, in a page's size. */
export const ButtonLink = ({ variant, className, children, ...props }: ButtonLinkProps) => (
  <Button asChild variant={variant} size="page" className={className}>
    <a {...props}>{children}</a>
  </Button>
);
