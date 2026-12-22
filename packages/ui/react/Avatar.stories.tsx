import type { Meta, StoryObj } from '@storybook/react-vite';

import { Avatar, AvatarGroup, AvatarGroupCount } from './Avatar.tsx';

// A picture of the story's own: one from the network would not be the same on every run.
const picture = `data:image/svg+xml,${encodeURIComponent(
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" fill="#2f6f4f"/><circle cx="16" cy="13" r="6" fill="#f2e9d8"/><path d="M5 32a11 11 0 0 1 22 0z" fill="#f2e9d8"/></svg>',
)}`;
/** Not an image: it fails to load, as a picture does offline. */
const broken = 'data:image/png;base64,';

const meta = {
  title: 'UI/Avatar',
  component: Avatar,
  args: { login: 'octocat', src: picture, alt: 'octocat' },
  argTypes: { size: { control: 'inline-radio', options: ['small', 'default'] } },
} satisfies Meta<typeof Avatar>;
export default meta;

type Story = StoryObj<typeof meta>;

export const Picture: Story = {};
export const Small: Story = { args: { size: 'small' } };
export const Fallback: Story = { args: { src: broken } };
export const SmallFallback: Story = { args: { src: broken, size: 'small' } };
export const WithoutPicture: Story = { args: { src: undefined } };

/** Beside a visible name the picture is decorative. */
export const BesideAName: Story = {
  args: { alt: '', size: 'small' },
  render: (args) => (
    <div className="flex flex-col gap-2">
      <span className="flex items-center gap-2">
        <Avatar {...args} /> octocat
      </span>
      <span className="flex items-center gap-2">
        <Avatar {...args} login="hubot" src={broken} /> hubot
      </span>
    </div>
  ),
};

export const Group: Story = {
  render: (args) => (
    <AvatarGroup>
      <Avatar {...args} />
      <Avatar login="hubot" src={broken} alt="hubot" size={args.size} />
      <Avatar login="monalisa" alt="monalisa" size={args.size} />
      <AvatarGroupCount aria-label="3 more reviewers">+3</AvatarGroupCount>
    </AvatarGroup>
  ),
};
export const SmallGroup: Story = { ...Group, args: { size: 'small' } };
