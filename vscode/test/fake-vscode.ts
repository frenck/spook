import { registerHooks } from "node:module";

import * as values from "./vscode.ts";

type Matches = string | ((name: string, importer?: string) => boolean);
type Answer = (...given: any[]) => Value | Promise<Value>;
type Plain = string | number | boolean | null | undefined | void;
type Value = Answer | Fake | object | Plain;
// Written so that a function in a fake needs no types for what it is given.
export type Fake = { [name: string]: Value } & ThisType<any>;

const fakes: Fake[] = [];
Object.assign(globalThis, { fakes });

// Every import of a module gets `fake` instead, from here on. A name that is
// not in there is an error at the import. `module` is what an import says, or a
// function that is asked about it.
export function fakeModule(module: Matches, fake: Fake) {
  const names = Object.keys(fake).join();
  const code = `export const {${names}} = globalThis.fakes[${fakes.length}];`;
  const url = "data:text/javascript," + encodeURIComponent(code);
  const matches =
    typeof module === "string" ? (name: string) => name === module : module;
  fakes.push(fake);

  registerHooks({
    resolve: (name, context, next) =>
      matches(name, context.parentURL)
        ? { url, shortCircuit: true }
        : next(name, context),
  });
}

// Namespaces like `window` and tables like `CodeActionKind`, and not the classes.
const isTable = (value: unknown): value is object =>
  typeof value === "object" && value !== null;

// Gives this test file a VS Code: the values that all tests share, and what this
// test adds to them or has another idea of. A namespace in `own` still has what
// the shared one does, as far as the test says nothing about it. Import what is
// tested after calling this, as that is when it looks for VS Code.
export function fakeVscode(
  own: Fake = {},
): typeof values & { [name: string]: any } {
  const vscode: Fake = { ...values, ...own };
  for (const [name, shared] of Object.entries(values)) {
    const mine = vscode[name];
    if (mine !== shared && isTable(mine) && isTable(shared))
      Object.setPrototypeOf(mine, shared);
  }
  fakeModule("vscode", vscode);

  return vscode as typeof values;
}
