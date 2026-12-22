import { getModel } from '../../../stores/viewer.ts';

/** The wordmark and what the report is of: the pull request, the label, the commit and when. */
export const Brand = () => {
  const { meta } = getModel();
  return (
    <header className="brand">
      <h1>storydiff</h1>
      <p className="meta" id="meta">
        {meta.prUrl ? (
          <span>
            <a href={meta.prUrl}>{meta.prLabel}</a>
          </span>
        ) : null}
        {meta.label ? <span>{meta.label}</span> : null}
        {meta.sha ? <span>{meta.sha}</span> : null}
        <span>{meta.generated}</span>
      </p>
    </header>
  );
};
