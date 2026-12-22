// Android device helpers shared by actions/android and actions/react-native (capture on an emulator).
// Dependency-free.

import fs from 'node:fs';
import path from 'node:path';

/** The Android SDK folder (ANDROID_HOME, else ANDROID_SDK_ROOT), or '' when neither is set. */
export function androidSdk(env: NodeJS.ProcessEnv = process.env): string {
  return env.ANDROID_HOME || env.ANDROID_SDK_ROOT || '';
}

/** The SDK's adb when there is one, else adb from PATH. */
export function adbExecutable(env: NodeJS.ProcessEnv = process.env): string {
  const sdk = androidSdk(env);
  const adb = sdk ? path.join(sdk, 'platform-tools', 'adb') : '';
  return adb && fs.existsSync(adb) ? adb : 'adb';
}

/** The serials of the devices `adb devices` lists as ready (state "device", not offline or unauthorized). */
export function readyDevices(adbDevicesOutput: string): string[] {
  return adbDevicesOutput
    .split('\n')
    .slice(1) // "List of devices attached"
    .map((line) => line.trim().split(/\s+/))
    .filter((parts) => parts[1] === 'device')
    .map((parts) => parts[0]);
}

/** Global settings that, set to 0, turn animations off so no screenshot catches a transition. */
export const ANIMATION_SCALES = ['window_animation_scale', 'transition_animation_scale', 'animator_duration_scale'] as const;

/**
 * The APKs Gradle built for a variant ("freeDebug", "freeDebugAndroidTest"), found through the
 * output-metadata.json it writes next to them: with two flavor dimensions the folder's name cannot
 * be told from the variant's (freeProdDebug is in freeProd/debug).
 */
export function variantApks(apkRoot: string, variantName: string): string[] {
  if (!fs.existsSync(apkRoot)) return [];
  return fs
    .readdirSync(apkRoot, { recursive: true, encoding: 'utf8' })
    .filter((file) => path.basename(file) === 'output-metadata.json')
    .flatMap((file) => {
      const metadata = JSON.parse(fs.readFileSync(path.join(apkRoot, file), 'utf8')) as {
        variantName?: string;
        elements?: { outputFile: string }[];
      };
      if (metadata.variantName !== variantName) return [];
      return (metadata.elements ?? []).map((e) => path.join(apkRoot, path.dirname(file), e.outputFile));
    });
}
