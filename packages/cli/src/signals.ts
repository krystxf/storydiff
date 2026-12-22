/** The signals that stop a run, with the exit code that says so. */
export const SIGNAL_EXIT = { SIGINT: 130, SIGTERM: 143, SIGHUP: 129 } as const;
export type StopSignal = keyof typeof SIGNAL_EXIT;

/** Handle Ctrl+C (SIGINT), SIGTERM and SIGHUP with `handler`, until the returned function is called. */
export function onStopSignals(handler: (signal: StopSignal) => void): () => void {
  const signals = Object.keys(SIGNAL_EXIT) as StopSignal[];
  for (const signal of signals) process.on(signal, handler);
  return () => {
    for (const signal of signals) process.removeListener(signal, handler);
  };
}
