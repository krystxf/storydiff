Storybook visual regression in one updating PR comment, with before/after/diff comparisons and comment-based approvals. Works in private repositories without an external service.

## Upgrading from v1

- Use `krystxf/storybook-vrt@v2` (or pin `v2.0.0`).
- Create a `VRT_ATTACHMENT_TOKEN` repository secret using a user PAT or OAuth token with repository push access, and pass it through the required `attachment-token` input. The built-in Actions token cannot upload images.
- Remove the `snapshot-branch` input. Use `contents: read`, add `actions: read`, and retain `pull-requests: write` and `statuses: write`.
- Merge the workflow update into your default branch so approval-comment events use the new version.
- Rerun checks on open PRs before deleting the old snapshot branch. Approval reports now follow Actions artifact retention; rerun checks if a report expires.

Requires Node 24 (or ≥ 22.18) and GitHub CLI ≥ 2.99 with attachment support.

The full workflow was verified in the [demo PR](https://github.com/krystxf/storybook-vrt-example/pull/21), including image publishing; report retrieval and approval rendering were also verified.

See the [README](https://github.com/krystxf/storybook-vrt#quickstart) for setup and migration instructions.
