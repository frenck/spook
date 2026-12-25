import { registerHooks } from "node:module";

import * as values from "./vscode.ts";

type Added = Record<string, unknown>;

// Gives this test file a VS Code: the values that all tests share, and what this
// test adds to them or has another idea of. Import what is tested after calling
// it, as that is when it looks for VS Code. A name nobody gave is an error there.
export function fakeVscode<Own extends Added = Record<never, never>>(
  own?: Own,
) {
  const all = { ...values, ...own };
  Object.assign(globalThis, { fakeVscode: all });
  const url =
    "data:text/javascript," +
    encodeURIComponent(
      `export const {${Object.keys(all).join()}} = globalThis.fakeVscode;`,
    );

  registerHooks({
    resolve: (name, context, next) =>
      name === "vscode" ? { url, shortCircuit: true } : next(name, context),
  });

  return all as unknown as Omit<typeof values, keyof Own> & Own;
}
