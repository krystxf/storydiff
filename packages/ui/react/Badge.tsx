// shadcn/ui's Badge, restyled as a reviewer's verdict: a small pill in the tone of what it means, with an
// icon of its own, so that the color is never all that tells one from another. Its label says which.

import { cva, type VariantProps } from 'class-variance-authority';
import { cn } from 'cn';
import type { ComponentProps, ReactNode } from 'react';

import { CheckIcon, ClockIcon, CommentIcon, CrossIcon, MinusIcon } from './Icons.tsx';

// NOTE: one string, not a call to cn: a call would keep this in the report's script when nothing uses the badge.
const badgeVariants = cva(
  'inline-flex h-6 w-fit shrink-0 items-center gap-1 rounded-4xl px-2 text-xs font-medium whitespace-nowrap [&>svg]:size-3 [&>svg]:line-icon',
  {
    variants: {
      /** uncounted: a verdict that does not count toward the review. */
      variant: {
        approved: 'bg-added-container text-on-added-container',
        rejected: 'bg-danger-container text-on-danger-container',
        comment: 'bg-secondary-container text-on-secondary-container',
        waiting: 'bg-caution-container text-caution',
        uncounted: 'border border-dashed border-input text-on-surface-variant',
      },
    },
  },
);

type Variant = NonNullable<VariantProps<typeof badgeVariants>['variant']>;

const icons = {
  approved: CheckIcon,
  rejected: CrossIcon,
  comment: CommentIcon,
  waiting: ClockIcon,
  uncounted: MinusIcon,
} satisfies Record<Variant, unknown>;

type Props = ComponentProps<'span'> & { variant: Variant; children: ReactNode };

export const Badge = ({ variant, className, children, ...props }: Props) => {
  const Icon = icons[variant];
  return (
    <span data-slot="badge" data-variant={variant} className={cn(badgeVariants({ variant }), className)} {...props}>
      <Icon />
      {children}
    </span>
  );
};
