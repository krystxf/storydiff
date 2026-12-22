import type { ComponentProps } from 'react';
import { cn } from './cn.ts';

type ButtonProps = ComponentProps<'button'> & {
  /** primary: the one thing to do; secondary: the others. */
  tone?: 'primary' | 'secondary';
};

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
