import assert from "node:assert/strict";
import test from "node:test";

import { fakeVscode } from "../fake-vscode.ts";

const { commands } = fakeVscode();

const { registerMenuNames } = await import("../../src/editor/menu-names.ts");

test("a short name in a menu runs the same command on the same row", async () => {
  const ran: unknown[] = [];
  commands.executeCommand = (...call: unknown[]) => ran.push(call);
  registerMenuNames();

  const row = { id: "light.hall" };
  commands["spook.whereUsed"](row, [row]);
  commands["spook.showEntityRuns"](row);
  assert.deepEqual(ran, [
    ["spook.entityReferences", row, [row]],
    ["spook.entityRuns", row],
  ]);
});
