// The few icons the viewer draws: 16-unit strokes in currentColor, as the report has always had them
// (no icon library: a dozen paths cost less than one).

import type { ComponentProps, ReactNode } from 'react';

type Props = ComponentProps<'svg'>;

const Svg = ({ children, ...props }: Props & { children: ReactNode }) => (
  <svg viewBox="0 0 16 16" aria-hidden="true" {...props}>
    {children}
  </svg>
);

export const MenuIcon = (props: Props) => (
  <Svg {...props}>
    <path d="M2 4h12M2 8h12M2 12h12" />
  </Svg>
);
export const CheckIcon = (props: Props) => (
  <Svg {...props}>
    <path d="m3 8.5 3.2 3.2L13 4.8" />
  </Svg>
);
export const CrossIcon = (props: Props) => (
  <Svg {...props}>
    <path d="m4 4 8 8M12 4l-8 8" />
  </Svg>
);
export const ChevronLeftIcon = (props: Props) => (
  <Svg {...props}>
    <path d="M10 3 5 8l5 5" />
  </Svg>
);
export const ChevronRightIcon = (props: Props) => (
  <Svg {...props}>
    <path d="m6 3 5 5-5 5" />
  </Svg>
);
export const ChevronDownIcon = (props: Props) => (
  <Svg {...props}>
    <path d="m4 6 4 4 4-4" />
  </Svg>
);
export const DiffIcon = (props: Props) => (
  <Svg {...props}>
    <rect x="1.8" y="1.8" width="8.4" height="8.4" rx="2" />
    <path d="M13.2 6v5.2a2 2 0 0 1-2 2H6" />
  </Svg>
);
export const FocusIcon = (props: Props) => (
  <Svg {...props}>
    <circle cx="8" cy="8" r="4" />
    <path d="M8 1.5v3M8 11.5v3M1.5 8h3M11.5 8h3" />
  </Svg>
);
export const FlashIcon = (props: Props) => (
  <Svg {...props}>
    <path d="M9.2 1.5 3.6 9h4l-.8 5.5L12.4 7h-4z" />
  </Svg>
);
export const MinusIcon = (props: Props) => (
  <Svg {...props}>
    <path d="M3 8h10" />
  </Svg>
);
export const PlusIcon = (props: Props) => (
  <Svg {...props}>
    <path d="M3 8h10M8 3v10" />
  </Svg>
);
export const PlayIcon = (props: Props) => (
  <Svg {...props}>
    <path d="M5 3v10l8-5-8-5Z" />
  </Svg>
);
export const A11yIcon = (props: Props) => (
  <Svg {...props}>
    <circle cx="8" cy="8" r="6.5" />
    <circle cx="8" cy="4.9" r=".6" />
    <path d="M4.6 6.7c2.2.6 4.6.6 6.8 0M8 7.3v2.4M6.2 12.2 8 9.7l1.8 2.5" />
  </Svg>
);
export const CornersIcon = (props: Props) => (
  <Svg {...props}>
    <path d="M2 6V2h4M14 6V2h-4M2 10v4h4M14 10v4h-4" />
  </Svg>
);
export const WarningIcon = (props: Props) => (
  <Svg {...props}>
    <path d="M8 2.2 14.3 13H1.7L8 2.2ZM8 6.4v3.2M8 11.4v.2" />
  </Svg>
);
export const FolderIcon = (props: Props) => (
  <Svg {...props}>
    <path d="M1.75 4.5c0-.83.67-1.5 1.5-1.5h2.7l1.5 1.5h5.3c.83 0 1.5.67 1.5 1.5v6c0 .83-.67 1.5-1.5 1.5h-9.5c-.83 0-1.5-.67-1.5-1.5z" />
  </Svg>
);
export const ComponentIcon = (props: Props) => (
  <Svg {...props}>
    <rect x="2.25" y="2.25" width="11.5" height="11.5" rx="2.5" />
    <path d="M8 2.25v11.5M2.25 8h11.5" />
  </Svg>
);
export const CommentIcon = (props: Props) => (
  <Svg {...props}>
    <path d="M2 3.5h12v8H7.5L4 14v-2.5H2z" />
  </Svg>
);
export const ClockIcon = (props: Props) => (
  <Svg {...props}>
    <circle cx="8" cy="8" r="6.2" />
    <path d="M8 4.5V8l2.4 1.6" />
  </Svg>
);
