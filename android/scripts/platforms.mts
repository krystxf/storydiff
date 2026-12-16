// Dependency-free, so evaluate.mts can use it on the approval path without installing packages.
// One platform today; add e.g. 'tablet' here (and a capture job for it) to compare more devices.
export type Platform = 'android';
export const PLATFORMS: readonly Platform[] = ['android'];
export const PLATFORM_LABEL: Record<Platform, string> = { android: 'Android' };
export const isPlatform = (p: unknown): p is Platform => PLATFORMS.includes(p as Platform);
