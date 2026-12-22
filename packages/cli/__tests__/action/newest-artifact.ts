// Which of a workflow run's artifacts is the one the current attempt uploaded. A re-run keeps the
// artifacts of the earlier attempts under the same run, and GitHub lists them by id, highest
// first, which is not the order they were uploaded in: a later upload can get a lower id.

export type Artifact = {
  id: number;
  name: string;
  created_at: string;
};

/** The newest artifact of that name uploaded since the attempt started. */
export function newestArtifact(artifacts: Artifact[], name: string, attemptStartedAt: string): Artifact | undefined {
  const since = Date.parse(attemptStartedAt);
  return artifacts
    .filter((a) => a.name === name && Date.parse(a.created_at) >= since)
    .sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at))[0];
}
