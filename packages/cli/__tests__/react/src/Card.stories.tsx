import type { Meta, StoryObj } from '@storybook/react-vite';

import { Card } from './Card';

const meta = { title: 'UI/Card', component: Card } satisfies Meta<typeof Card>;
export default meta;

export const Default: StoryObj<typeof meta> = { args: { title: 'Invoice', body: 'Due in 14 days.' } };
