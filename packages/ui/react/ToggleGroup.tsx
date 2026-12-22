// shadcn/ui's ToggleGroup (Radix), as a compound component: one choice among buttons, as radios with
// a roving focus (the arrow keys move between them, Tab leaves the group). Its look comes from the
// caller; className="segmented" is the connected row of buttons (../segmented.css).
import * as ToggleGroupPrimitive from '@radix-ui/react-toggle-group';
import type { ComponentProps } from 'react';

type RootProps = ComponentProps<typeof ToggleGroupPrimitive.Root>;
type ItemProps = ComponentProps<typeof ToggleGroupPrimitive.Item>;

const ToggleGroupRoot = (props: RootProps) => <ToggleGroupPrimitive.Root data-slot="toggle-group" {...props} />;
const ToggleGroupItem = (props: ItemProps) => <ToggleGroupPrimitive.Item data-slot="toggle-group-item" {...props} />;

export const ToggleGroup = Object.assign(ToggleGroupRoot, { Item: ToggleGroupItem });
