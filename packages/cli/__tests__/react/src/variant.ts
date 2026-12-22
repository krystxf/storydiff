// The same Storybook is built in three states, chosen with STORYBOOK_VARIANT:
//   base  the components as they are
//   head  a pull request that restyles the primary button and nothing else (the tests)
//   demo  a pull request that also restyles the card (the sample report on the website)
const variant = import.meta.env.STORYBOOK_VARIANT;

export const buttonRestyled = variant === 'head' || variant === 'demo';
export const cardRestyled = variant === 'demo';
