// Read what a `catch` caught, which can be anything.
//
// packages/cli/src and packages/native-core/scripts have the same file, because each action runs
// with one of the packages only. A test fails when they differ. status.ts uses it before any npm
// install: nothing from npm.

export const messageOf = (err: unknown): string => (err instanceof Error ? err.message : String(err));
