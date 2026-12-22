// How the action self-test (action/verify.ts) picks the artifact to check.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { newestArtifact } from './action/newest-artifact.ts';

const artifact = (id: number, created_at: string, name = 'storydiff-report.html') => ({ id, name, created_at });

describe('newestArtifact', () => {
  // A re-run as GitHub listed it: the second attempt's upload has the lower id, so it comes last.
  const listed = [
    artifact(17571355091, '2026-12-22T16:44:53Z', 'storydiff-report-96-abc'),
    artifact(17569808550, '2026-12-22T16:40:58Z'),
    artifact(17568144634, '2026-12-22T16:44:48Z'),
  ];

  it('takes the upload of the current attempt, whatever the ids and the order', () => {
    for (const list of [listed, listed.toReversed()])
      assert.equal(newestArtifact(list, 'storydiff-report.html', '2026-12-22T16:43:31Z')?.id, 17568144634);
  });

  it('takes the newest of several from the attempt', () => {
    assert.equal(newestArtifact(listed, 'storydiff-report.html', '2026-12-22T16:37:38Z')?.id, 17568144634);
  });

  it('counts an upload made in the second the attempt started', () => {
    assert.equal(newestArtifact(listed, 'storydiff-report.html', '2026-12-22T16:44:48Z')?.id, 17568144634);
  });

  it('finds nothing when the attempt uploaded none, though an earlier one did', () => {
    assert.equal(newestArtifact(listed.slice(0, 2), 'storydiff-report.html', '2026-12-22T16:43:31Z'), undefined);
  });
});
