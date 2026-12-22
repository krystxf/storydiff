import type { ComponentProps } from 'react';

type Props = ComponentProps<'kbd'>;

/** A key chip. Its base look (a small rounded mono label) is the `kbd` rule of the page; contexts tint it. */
export const Kbd = ({ className, ...props }: Props) => <kbd data-slot="kbd" className={className} {...props} />;
