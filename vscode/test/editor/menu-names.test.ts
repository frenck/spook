import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";

const api =
  "data:text/javascript," +
  encodeURIComponent(`
  export const commands = {};
  export const Disposable = { from: (...items) => items };
`);
const { commands } = await import(api);
const hooks = registerHooks({
  resolve(name, context, next) {
    return name === "vscode"
      ? { url: api, shortCircuit: true }
      : next(name, context);
  },
});
const { registerMenuNames } =
  await import("../../src/editor/menu-names.ts").finally(() =>
    hooks.deregister(),
  );

test("a short name in a menu runs the same command on the same row", async () => {
  const registered = new Map<string, (...args: unknown[]) => unknown>();
  const ran: unknown[] = [];
  commands.registerCommand = (
    id: string,
    run: (...args: unknown[]) => unknown,
  ) => registered.set(id, run);
  commands.executeCommand = (...call: unknown[]) => ran.push(call);
  registerMenuNames();

  const row = { id: "light.hall" };
  registered.get("spook.whereUsed")!(row, [row]);
  registered.get("spook.showEntityRuns")!(row);
  assert.deepEqual(ran, [
    ["spook.entityReferences", row, [row]],
    ["spook.entityRuns", row],
  ]);
});
