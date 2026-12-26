import { cn } from 'cn';
import type { ComponentProps } from 'react';

import { Shape } from './Shape.tsx';

type WordmarkProps = Omit<ComponentProps<'h1'>, 'children'>;

/**
 * The name as a page's heading, lowercase in its own serif. The page gives the size, as it does for text. Drawn, so that a
 * report has no font to load: "storydiff" in Libre Baskerville Bold, 1000 units to the em, the baseline at 0.
 */
export const Wordmark = (props: WordmarkProps) => (
  <h1 {...props}>
    <svg viewBox="0 -900 4485 1150" role="img" aria-label="storydiff" className="block h-lh w-[4.485em] overflow-visible fill-current">
      <path d="M107-35 85 0H54v-182h42q17 71 49 105 32 33 83 33 37 0 58-15 20-16 20-43 0-19-11-36-11-18-34-36-24-19-61-39-50-28-81-54-32-27-46-56-15-29-15-63 0-45 22-80 21-35 58-55t83-20q31 0 62 9t53 25l18-24h26v151h-39q-23-57-47-82-25-25-60-25-28 0-44 15-17 15-17 40 0 28 25 53t81 55q54 29 88 57 33 28 48 58t15 66q0 69-49 111-50 42-133 42-43 0-80-11-37-12-61-34m447-440h-73v-45q59-17 100-52t61-79h51v121h115v55H693v307q0 61 14 88 14 26 45 26 20 0 35-8 14-9 24-28l21 29q-28 71-132 71-69 0-107-32-39-32-39-90Zm602-65q60 0 113 20t94 57 65 86 23 108q0 61-23 112-24 51-65 89-41 37-94 58-53 20-113 20-59 0-111-20-53-21-93-58-41-38-64-89t-23-112q0-79 40-140t106-96 145-35m0 58q-40 0-70 27-31 27-47 75-17 48-17 112 0 99 37 158 36 59 97 59 63 0 101-59 37-60 37-158 0-64-17-112t-48-75-73-27m580 279v48q0 51 7 76 7 24 30 31t69 8V0h-334v-40q41-3 60-11 18-8 24-32 5-24 5-74v-122q0-62-3-99-4-38-13-57-10-20-28-26-19-7-49-7v-35l200-37 16 115h4q27-53 71-84t93-31q38 0 62 19t24 48q0 32-18 54-19 22-51 22-20 0-34-10l-27-20q-12-10-26-10-19 0-36 25t-28 67q-8 30-13 68-5 37-5 74m746-120-229 480q-21 44-64 74-43 29-87 29-33 0-53-16t-20-43q0-25 18-39 17-14 56-17 46-4 74-18t41-38l27-52-177-438q-15-39-26-57-12-19-27-25t-41-7v-40h303v40q-39 0-54 8-16 7-16 27 0 7 3 18l6 22 102 292h4l86-195 28-65 13-38q3-14 3-25 0-26-14-35-15-9-59-9v-40h241v40q-19 0-33 6-15 5-29 22t-32 50-44 89m400 333q-76 0-134-34-59-35-92-96-33-62-33-141 0-80 33-143t91-99 129-37q50 0 89 15t67 51h4v-85l-1-101q-2-43-5-56-4-21-30-30-26-10-79-10v-34l253-40v572q0 74 2 115 1 41 5 62 5 26 18 34 13 7 56 7v39l-190 11v-74h-4q-34 37-79 56-46 18-100 18m152-258v-39q0-38-8-70-8-33-24-58-18-29-46-44t-60-15q-58 0-89 55-32 54-32 156 0 103 31 160 31 56 89 56 33 0 63-17t49-46q14-22 21-54 6-33 6-84m491-292v376q0 53 6 79 5 26 24 35 19 8 57 10V0h-315v-40q38-2 57-11 19-10 26-34 6-25 6-72v-123q0-58-2-96t-5-51q-5-25-22-33-18-8-64-8v-34Zm-147-213q0-32 23-54 22-23 55-23 32 0 55 23 22 22 22 54 0 33-22 56-23 22-55 22-33 0-55-22-23-23-23-56M3654 0v-40q40-2 59-10 19-9 25-33 6-25 6-75v-317h-108v-55h108v-56q0-73 32-127 32-55 89-86t132-31q68 0 112 24t44 61q0 22-17 38-17 15-43 15-25 0-37-16t-35-40q-17-18-28-22t-19-4q-19 0-38 10-19 9-32 29t-17 51-4 82v72h169v55h-169v309q0 50 9 77t33 38 67 11V0Zm433 0v-40q40-2 59-10 19-9 25-33 6-25 6-75v-317h-108v-55h108v-56q0-73 32-127 32-55 89-86t132-31q68 0 112 24t44 61q0 22-17 38-17 15-43 15-25 0-37-16t-35-40q-17-18-28-22t-19-4q-19 0-38 10-19 9-32 29t-17 51-4 82v72h169v55h-169v309q0 50 9 77t33 38 67 11V0Z" />
    </svg>
  </h1>
);

type WordmarkLinkProps = Omit<ComponentProps<'a'>, 'children'> & { href: string };

/** The name as a link (home), after a blob that turns into a clover under the pointer. */
export const WordmarkLink = ({ className, ...props }: WordmarkLinkProps) => (
  <a className={cn('group inline-flex items-center gap-2.5 font-brand text-wordmark font-bold', className)} {...props}>
    <Shape shape="cookie" isMorphing className="inline-block size-6.5 flex-none bg-primary group-hover:rotate-90 group-hover:clip-clover" />
    storydiff
  </a>
);
