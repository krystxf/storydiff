Screenshots currently accumulate as commits on `vrt-snapshots`. This change uploads before/after/diff PNGs as GitHub attachments and embeds their hosted URLs in the sticky report, without image commits.

Approval events retrieve the report and image URLs from an Actions artifact keyed to the PR head SHA. Uploads are batched at 50 files, and temporary upload comments are removed after the report is published.

This is v2: callers must provide `attachment-token` from a user PAT/OAuth secret with repository push access. Actions installation tokens cannot upload attachments. The normal workflow token handles reports and statuses. `snapshot-branch` is removed. The documentation includes setup, permissions, artifact retention, and migration instructions.

Validation: local type checking and whitespace checks pass; CI passed for the runtime implementation. The full beta Storybook workflow passed in https://github.com/krystxf/storybook-vrt-example/pull/21 and posted hosted attachment images. A mocked 51-image test verified batching, URL persistence, deferred cleanup, and installation-token rejection. Approval rendering was verified locally; comment-triggered artifact retrieval remains to be exercised after updating the example default-branch workflow.
