/** The device family a screenshot comes from. */
export const PLATFORMS = ['ios', 'android'] as const;
export type Platform = (typeof PLATFORMS)[number];
export const PLATFORM_LABEL: Record<Platform, string> = { ios: 'iOS', android: 'Android' };
export const isPlatform = (p: unknown): p is Platform => PLATFORMS.some((platform) => platform === p);
