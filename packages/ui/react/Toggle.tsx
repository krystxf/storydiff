// shadcn/ui's Toggle (Radix): a button with aria-pressed. Its look comes from the caller.

import { Toggle as TogglePrimitive } from 'radix-ui';
import type { ComponentProps } from 'react';

type Props = ComponentProps<typeof TogglePrimitive.Root>;

export const Toggle = (props: Props) => <TogglePrimitive.Root data-slot="toggle" {...props} />;
