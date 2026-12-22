import { isCardRestyled } from './variant';

export function Card({ title, body }: { title: string; body: string }) {
  return (
    <div
      style={{
        width: 280,
        padding: isCardRestyled ? 20 : 16,
        border: isCardRestyled ? '2px solid #7c3aed' : '1px solid #94a3b8',
        borderRadius: isCardRestyled ? 20 : 8,
        font: '14px/20px system-ui, sans-serif',
      }}
    >
      <strong>{title}</strong>
      <p style={{ margin: '8px 0 0' }}>{body}</p>
    </div>
  );
}
