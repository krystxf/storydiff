/// <reference types="vite/client" />
// The same Storybook is built in three states, chosen with STORYBOOK_VARIANT:
//   base  the components as they are
//   head  a pull request that restyles the primary button and nothing else (the tests)
//   demo  a pull request that also restyles the card (the sample report on the website)
const variant: unknown = import.meta.env.STORYBOOK_VARIANT;

export const isButtonRestyled = variant === 'head' || variant === 'demo';
export const isCardRestyled = variant === 'demo';
