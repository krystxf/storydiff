/* oxlint-disable typescript/no-unsafe-type-assertion */
/** The signals that stop a run, with the exit code that says so. */
export const SIGNAL_EXIT = { SIGINT: 130, SIGTERM: 143, SIGHUP: 129, SIGQUIT: 131 } as const;
export type StopSignal = keyof typeof SIGNAL_EXIT;

/** Handle Ctrl+C (SIGINT), SIGTERM, SIGHUP and Ctrl+\ (SIGQUIT) with `handler`, until the returned function is called. */
export function onStopSignals(handler: (signal: StopSignal) => void): () => void {
  const signals = Object.keys(SIGNAL_EXIT) as StopSignal[];
  for (const signal of signals) process.on(signal, handler);
  return () => {
    for (const signal of signals) process.removeListener(signal, handler);
  };
}

/** Whether a process is running. */
export function isRunning(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'EPERM'; // it is, as another user's
  }
}
