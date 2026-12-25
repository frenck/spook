// Ends early when it is no longer needed, and never fails for that.
export function pause(ms: number, signal: AbortSignal) {
  return new Promise<void>((resolve) => {
    // Waiting for a restart pauses every second on the same signal, so nothing
    // may stay behind on it.
    function end() {
      clearTimeout(timer);
      signal.removeEventListener("abort", end);
      resolve();
    }

    const timer = setTimeout(end, ms);
    signal.addEventListener("abort", end);
    if (signal.aborted) end();
  });
}

// Ends when it is no longer needed, or when it takes too long.
export function timely(signal: AbortSignal | undefined, ms: number) {
  const timeout = AbortSignal.timeout(ms);
  return signal ? AbortSignal.any([signal, timeout]) : timeout;
}
