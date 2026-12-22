// shadcn/ui's Avatar (Radix), restyled: a person's picture, round, with the first letter of their login
// where there is no picture (none given, it failed to load, or the report is read offline). Several of
// them stack in an AvatarGroup, which counts the rest in an AvatarGroupCount.

import { cva, type VariantProps } from 'class-variance-authority';
import { cn } from 'cn';
import { Avatar as AvatarPrimitive } from 'radix-ui';
import type { ComponentProps } from 'react';

const avatarVariants = cva('relative flex shrink-0 rounded-full select-none', {
  variants: {
    /** small: a row of a list; default: an entry of a discussion. */
    size: { small: 'size-6', default: 'size-8' },
  },
  defaultVariants: { size: 'default' },
});

type AvatarProps = Omit<ComponentProps<typeof AvatarPrimitive.Root>, 'children'> &
  VariantProps<typeof avatarVariants> & {
    login: string;
    /** The picture's address; without one there is only the letter. */
    src?: string;
    /** What the picture says, for who cannot see it; empty when the name is written beside it. */
    alt: string;
  };

export const Avatar = ({ login, src, alt, size = 'default', className, ...props }: AvatarProps) => (
  <AvatarPrimitive.Root
    data-slot="avatar"
    data-size={size}
    className={cn(
      avatarVariants({ size }),
      // A hairline over the picture, so that a light one does not run into a light page.
      'after:pointer-events-none after:absolute after:inset-0 after:rounded-full after:border after:border-border',
      className,
    )}
    {...props}
  >
    <AvatarPrimitive.Image data-slot="avatar-image" src={src} alt={alt} className="size-full rounded-full object-cover" />
    <AvatarPrimitive.Fallback
      data-slot="avatar-fallback"
      // It stands for the picture: named as that would be, or hidden like a decorative one.
      {...(alt ? { role: 'img', 'aria-label': alt } : { 'aria-hidden': true })}
      className={cn(
        'flex size-full items-center justify-center rounded-full bg-surface-highest font-medium text-on-surface-variant',
        size === 'small' ? 'text-xs' : 'text-sm',
      )}
    >
      {login.charAt(0).toUpperCase()}
    </AvatarPrimitive.Fallback>
  </AvatarPrimitive.Root>
);

/** Avatars that belong together, overlapping, each ringed in the page's color. */
export const AvatarGroup = ({ className, ...props }: ComponentProps<'div'>) => (
  <div
    data-slot="avatar-group"
    className={cn('group/avatar-group flex -space-x-1.5 *:ring-2 *:ring-background has-data-[size=small]:-space-x-1', className)}
    {...props}
  />
);

/** How many more there are than the group shows, as its last circle. It needs a name that says of what. */
export const AvatarGroupCount = ({ className, ...props }: ComponentProps<'span'> & { 'aria-label': string }) => (
  <span
    data-slot="avatar-group-count"
    role="img"
    className={cn(
      'relative flex size-8 shrink-0 items-center justify-center rounded-full bg-surface-highest text-xs font-medium text-on-surface-variant',
      'group-has-data-[size=small]/avatar-group:size-6',
      className,
    )}
    {...props}
  />
);
