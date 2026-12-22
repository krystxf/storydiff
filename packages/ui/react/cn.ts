/** Joins class names, with conditions. NOTE: they are joined, not merged (merging is tailwind-merge or shadcn's cn package,
 *  26 KB and more in every report). So a component must not set one property twice with the same weight: its variants
 *  exclude each other. And a caller's class adds what the component leaves open; it does not replace the component's own. */
export { clsx as cn } from 'clsx';
