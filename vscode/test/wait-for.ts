// The real clock, also for a test that has one of its own.
const { setTimeout: later } = globalThis;
const limit = 10_000;

// A hash, a file or a socket takes as long as it takes, and on a busy machine
// that is long. So wait for what it leads to, and never for an amount of time.
// The limit only says what did not come, where a test would hang without it.
export async function waitFor(what: string, came: () => unknown) {
  const end = performance.now() + limit;
  while (!(await came())) {
    if (performance.now() > end)
      throw new Error(`Waited ${limit / 1000} seconds for ${what}`);
    await new Promise((resolve) => later(resolve, 1));
  }
}
