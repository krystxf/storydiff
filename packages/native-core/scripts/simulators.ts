// iOS simulator helpers shared by actions/ios and actions/react-native (capture on a simulator).
// Dependency-free.

export interface SimDevice {
  udid: string;
  name: string;
  state: string;
  isAvailable?: boolean;
}

export interface Simulator extends SimDevice {
  /** e.g. com.apple.CoreSimulator.SimRuntime.iOS-18-2 */
  runtime: string;
}

/** "com.apple.CoreSimulator.SimRuntime.iOS-18-2" -> [18, 2]; "27.2" -> [27, 2]. */
export const version = (s: string): number[] => (s.match(/(\d+(?:[-.]\d+)*)$/)?.[1] ?? '0').split(/[-.]/).map(Number);

export const compareVersions = (va: number[], vb: number[]): number => {
  for (let i = 0; i < Math.max(va.length, vb.length); i++) {
    const d = (va[i] ?? 0) - (vb[i] ?? 0);
    if (d) return d;
  }
  return 0;
};

/** "com.apple.CoreSimulator.SimRuntime.iOS-18-2" -> "iOS 18.2". */
export const runtimeName = (runtime: string): string =>
  runtime
    .split('.')
    .pop()!
    .replace(/^iOS-(\d+)-/, 'iOS $1.');

/**
 * The available iOS simulators from `xcrun simctl list devices available -j`'s `devices`,
 * newest runtime first (in simctl's order within a runtime).
 */
export function iosSimulators(devices: Record<string, SimDevice[]>): Simulator[] {
  return Object.keys(devices)
    .filter((runtime) => /SimRuntime\.iOS-/.test(runtime))
    .sort((a, b) => compareVersions(version(b), version(a)))
    .flatMap((runtime) => devices[runtime].map((d) => ({ ...d, runtime })))
    .filter((d) => d.isAvailable !== false);
}

/** `xcrun simctl status_bar <udid> override …` arguments: 9:41, full battery and signal. */
export const STATUS_BAR_OVERRIDE = [
  '--time',
  '9:41',
  '--dataNetwork',
  'wifi',
  '--wifiMode',
  'active',
  '--wifiBars',
  '3',
  '--cellularMode',
  'active',
  '--cellularBars',
  '4',
  '--batteryState',
  'charged',
  '--batteryLevel',
  '100',
] as const;
