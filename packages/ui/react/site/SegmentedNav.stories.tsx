import type { Meta, StoryObj } from '@storybook/react-vite';

import { SegmentedNav } from './SegmentedNav.tsx';

const PAGES = ['Web', 'iOS', 'Android', 'React Native', 'CLI', 'GitHub'];
const getLinks = (current?: string) => PAGES.map((label) => ({ href: `#${label}`, label, isCurrent: label === current }));

/** The website's nav. Compare it with UI/ToggleGroup: one look, on links here and on radios there. Point at a link and
 *  it darkens; press it and its corners tighten, but unlike a button it does not push its neighbors aside. */
const meta = {
  title: 'Site/SegmentedNav',
  component: SegmentedNav,
  args: { 'aria-label': 'Documentation', links: getLinks() },
} satisfies Meta<typeof SegmentedNav>;
export default meta;

type Story = StoryObj<typeof meta>;

/** On a page that is not in the nav: the home page. */
export const NoneCurrent: Story = {};
export const FirstCurrent: Story = { args: { links: getLinks('Web') } };
export const MiddleCurrent: Story = { args: { links: getLinks('Android') } };

/** With no room for all of them, as on a phone. */
export const Wrapped: Story = { ...MiddleCurrent, decorators: (Story) => <div className="max-w-90">{Story()}</div> };
