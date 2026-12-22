import type { ReactNode } from 'react';

import { isButtonRestyled } from './variant';

const isRestyled = isButtonRestyled;

export function Button({ variant = 'primary', children }: { variant?: 'primary' | 'secondary'; children: ReactNode }) {
  const primary = isRestyled ? '#16a34a' : '#7c3aed';
  return (
    <button
      type="button"
      style={{
        font: '600 14px/20px system-ui, sans-serif',
        padding: isRestyled && variant === 'primary' ? '10px 20px' : '8px 16px',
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
