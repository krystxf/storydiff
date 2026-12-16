// Dependency-free, so evaluate.mts can use it on the approval path without installing packages.
export type Platform = 'ios' | 'android';
export const PLATFORMS: readonly Platform[] = ['ios', 'android'];
export const PLATFORM_LABEL: Record<Platform, string> = { ios: 'iOS', android: 'Android' };
export const isPlatform = (p: unknown): p is Platform => PLATFORMS.includes(p as Platform);
