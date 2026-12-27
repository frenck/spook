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

// Lets everything that answers at once go by, however many steps it takes. Only
// for seeing that nothing happens, or where nothing shows that it is done. What
// needs real time, like a hash or a file, can take longer than any number.
export async function turns() {
  for (let turn = 0; turn < 20; turn++)
    await new Promise((resolve) => setImmediate(resolve));
}

// A promise that a test answers when it wants to.
export function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((done, fail) => {
    resolve = done;
    reject = fail;
  });

  return { promise, resolve, reject };
}
