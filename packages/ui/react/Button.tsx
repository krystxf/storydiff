import type { ComponentProps } from 'react';

import { cn } from './cn.ts';

type Tone = {
  /** primary: the one thing to do; secondary: the others. */
  tone?: 'primary' | 'secondary';
};

type ButtonProps = ComponentProps<'button'> & Tone;

/** A button with a label: a pill that tightens when pressed. An icon or a Kbd can sit beside the label. */
export const Button = ({ tone = 'secondary', className, ...props }: ButtonProps) => (
  <button type="button" className={cn('text-button', tone === 'primary' && 'primary', className)} {...props} />
);

/** Its icon is all there is to see, so it needs a name. */
type IconButtonProps = ComponentProps<'button'> & { 'aria-label': string };

/** A button with only an icon. A Toggle takes the same look from the class, `icon-button`. */
export const IconButton = ({ className, ...props }: IconButtonProps) => (
  <button type="button" className={cn('icon-button', className)} {...props} />
);

type ButtonLinkProps = ComponentProps<'a'> & Tone & { href: string };

/** A link drawn as a button, in a page's size: a pill that squares off under the pointer and more when pressed. */
export const ButtonLink = ({ tone = 'secondary', className, children, ...props }: ButtonLinkProps) => (
  <a
    className={cn(
      'inline-flex h-14 items-center rounded-xl px-7 text-body font-semibold motion-safe:transition-morph',
      'hover:rounded-[18px] active:rounded-[10px]',
      tone === 'primary' ? 'bg-primary text-on-primary' : 'bg-secondary-container text-on-secondary-container',
      className,
    )}
    {...props}
  >
    {children}
  </a>
);
