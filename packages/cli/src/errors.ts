// Read what a `catch` caught, which can be anything. status.ts uses it before any npm install: nothing
// from npm.

export const messageOf = (err: unknown): string => (err instanceof Error ? err.message : String(err));
