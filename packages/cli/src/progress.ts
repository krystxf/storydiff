// How far a long capture is: one line that is written over in a terminal, and now and then a line of
// its own anywhere else (a CI log, an agent), where nothing at all looks like a run that hangs.
const EVERY_MS = 15_000;

type Output = { isTTY?: boolean; write: (text: string) => unknown };
export type Progress = {
  /** One more is done. */
  step: () => void;
  /** Take the line away, before something else is printed or at the end. */
  clear: () => void;
};

export function startProgress(total: number, output: Output = process.stdout, everyMs = EVERY_MS): Progress {
  let done = 0;
  const text = (): string => `  ${done}/${total} screenshots`;
  if (output.isTTY && process.env.TERM !== 'dumb') {
    return {
      step: () => {
        done++;
        output.write(`\r${text()}`);
      },
      clear: () => output.write('\r\u001B[K'),
    };
  }
  let said = 0;
  const timer = setInterval(() => {
    if (done > said && done < total) output.write(`${text()}\n`);
    said = done;
  }, everyMs);
  timer.unref();
  const step = (): void => {
    done++;
  };
  return { step, clear: () => {} };
}
