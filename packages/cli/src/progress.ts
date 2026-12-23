// How far a long capture is: one line that is written over in a terminal, and now and then a line of
// its own anywhere else (a CI log, an agent), where nothing at all looks like a run that hangs.
import * as Effect from 'effect/Effect';

const EVERY = '15 seconds';

type Output = { isTTY?: boolean; write: (text: string) => unknown };
type Progress = {
  /** One more is done. */
  step: () => void;
  /** Take the line away, before something else is printed or at the end. */
  clear: () => void;
};

/** Says how far it is until the scope closes. */
export const startProgress = Effect.fnUntraced(function* (total: number, output: Output = process.stdout) {
  let done = 0;
  const text = (): string => `  ${done}/${total} screenshots`;
  if (output.isTTY && process.env.TERM !== 'dumb') {
    const line: Progress = {
      step: () => {
        done++;
        output.write(`\r${text()}`);
      },
      clear: () => output.write('\r\u001B[K'),
    };
    return line;
  }
  let said = 0;
  const report = Effect.sync(() => {
    if (done > said && done < total) output.write(`${text()}\n`);
    said = done;
  });
  yield* report.pipe(Effect.delay(EVERY), Effect.forever, Effect.forkScoped);
  const step = (): void => {
    done++;
  };
  return { step, clear: () => {} } satisfies Progress;
});
