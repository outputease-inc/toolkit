/**
 * What ends a command from outside: Ctrl+C, a `kill`, a closed window. Without a handler the process ends
 * at once and leaves what it had half done. A `kill -9` and a power cut cannot be handled.
 */

/** The exit code for each, as a shell has it for a program that the signal ended. */
export const STOP_EXIT = { SIGINT: 130, SIGTERM: 143, SIGHUP: 129 } as const;

export type StopSignal = keyof typeof STOP_EXIT;

/**
 * Calls `handler` for each of them instead of ending the process, which is then for the handler to do.
 * Returns the function that takes it off again.
 */
export function onStop(handler: (signal: StopSignal) => void): () => void {
  const signals = Object.keys(STOP_EXIT) as StopSignal[];
  // What is written to a closed window fails, and that would end the process before it hears the signal.
  const ignore = (): void => {};
  process.stdout.on("error", ignore);
  for (const signal of signals) process.on(signal, handler);
  return () => {
    process.stdout.removeListener("error", ignore);
    for (const signal of signals) process.removeListener(signal, handler);
  };
}

/** Lets the handler of a signal run that came during synchronous work, such as a program that was waited for. */
export const hearStops = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));
