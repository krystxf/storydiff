// Dependency-free, so evaluate.mts can use it on the approval path without installing packages.
// One platform today; add e.g. 'ipad' here (and a capture job for it) to compare more devices.
export type Platform = 'ios';
export const PLATFORMS: readonly Platform[] = ['ios'];
export const PLATFORM_LABEL: Record<Platform, string> = { ios: 'iOS' };
export const isPlatform = (p: unknown): p is Platform => PLATFORMS.includes(p as Platform);
