// Read what a `catch` caught, which can be anything.
//
// packages/cli/src and packages/native-core/scripts have the same file: neither package depends on the
// other. A test fails when they differ. status.ts of the CLI uses it before any npm install: nothing
// from npm.

export const messageOf = (err: unknown): string => (err instanceof Error ? err.message : String(err));
