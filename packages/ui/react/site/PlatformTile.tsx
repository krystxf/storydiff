import type { ShapeName } from '../../shapes.ts';
import { PlatformLogo, type Logo } from './PlatformLogo.tsx';

type Props = {
  href: string;
  title: string;
  summary: string;
  logo: Logo;
  shape: ShapeName;
};

/** A platform on the home page: its logo on a blob, its name and a line about it, linking to its docs. Under the
 *  pointer the tile rounds off and the blob grows. */
export const PlatformTile = ({ href, title, summary, logo, shape }: Props) => (
  <a
    className="group flex flex-col gap-1.5 rounded-xl bg-surface p-6 hover:rounded-[48px] hover:bg-primary-container hover:text-on-primary-container active:rounded-[16px] motion-safe:transition-morph"
    href={href}
  >
    <PlatformLogo {...logo} shape={shape} className="mb-8 size-21 group-hover:scale-110" />
    <h3 className="font-heading text-card-title font-bold">{title}</h3>
    <p className="text-detail text-on-surface-variant group-hover:text-inherit">{summary}</p>
  </a>
);
