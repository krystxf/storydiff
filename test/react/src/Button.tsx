import type { ReactNode } from 'react';

// The test builds this Storybook twice. STORYBOOK_VARIANT=head stands for a pull request
// that restyles the primary button and nothing else.
const head = import.meta.env.STORYBOOK_VARIANT === 'head';

export function Button({ variant = 'primary', children }: { variant?: 'primary' | 'secondary'; children: ReactNode }) {
  const primary = head ? '#16a34a' : '#7c3aed';
  return (
    <button
      type="button"
      style={{
        font: '600 14px/20px system-ui, sans-serif',
        padding: head && variant === 'primary' ? '10px 20px' : '8px 16px',
        border: 0,
        borderRadius: 6,
        color: '#ffffff',
        background: variant === 'primary' ? primary : '#475569',
      }}
    >
      {children}
    </button>
  );
}
