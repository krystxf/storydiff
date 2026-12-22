import { clsx, type ClassValue } from 'clsx';
import { extendTailwindMerge } from 'tailwind-merge';

// NOTE: the theme (packages/ui/tailwind.css) replaces Tailwind's colors and radii, so tailwind-merge is
// told which classes are colors and radii; otherwise it would not know that `bg-surface` and
// `bg-primary` conflict.
const COLORS = [
  'primary',
  'on-primary',
  'primary-container',
  'on-primary-container',
  'secondary-container',
  'on-secondary-container',
  'tertiary-container',
  'on-tertiary-container',
  'surface',
  'surface-low',
  'surface-container',
  'surface-high',
  'surface-highest',
  'on-surface',
  'on-surface-variant',
  'outline',
  'outline-variant',
  'scrim',
  'changed',
  'changed-container',
  'added',
  'added-container',
  'removed',
  'removed-container',
  'unchanged',
  'unchanged-container',
  'danger',
  'danger-container',
  'on-danger-container',
  'caution',
  'caution-container',
] as const;

const twMerge = extendTailwindMerge({
  extend: {
    theme: { color: [...COLORS], radius: ['xs', 'sm', 'md', 'lg', 'xl', '2xl'] },
  },
});

/** shadcn/ui's class name helper: clsx's conditions, then tailwind-merge drops the classes a later one overrides. */
export const cn = (...inputs: ClassValue[]): string => twMerge(clsx(inputs));
