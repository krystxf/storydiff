import { Fragment } from 'react';

type Props = {
  commands: readonly { comment: string; command: string }[];
};

/** Commands to type, each under a comment saying what it does, in a terminal's dark colors. */
export const Terminal = ({ commands }: Props) => (
  <pre className="overflow-x-auto rounded-xl bg-terminal p-7 text-note leading-[1.7] text-on-terminal">
    <code>
      {commands.map(({ comment, command }, index) => (
        <Fragment key={command}>
          {index > 0 && '\n\n'}
          <span className="text-on-terminal-variant">{`# ${comment}`}</span>
          {`\n${command}`}
        </Fragment>
      ))}
    </code>
  </pre>
);
