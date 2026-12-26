import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate } from "node:timers/promises";

import type { ExtensionContext } from "vscode";

import { clearHomePins } from "../../../src/editor/workspace/clear-pins.ts";

test("failed pin cleanup waits for pending watches and never exposes storage errors", async () => {
  let start!: () => void, release!: () => void;
  const started = new Promise<void>((resolve) => {
    start = resolve;
  });
  const pending = new Promise<void>((resolve) => {
    release = resolve;
  });
  const keys: string[] = [];
  const context = {
    globalState: {
      async update(key: string, value: unknown) {
        keys.push(key);
        assert.equal(value, undefined);
        if (key.startsWith("spook.pinnedDocuments:")) throw Error("private");
      },
    },
    secrets: {
      async delete(key: string) {
        keys.push(key);
        start();
        await pending;
      },
    },
  } as unknown as ExtensionContext;
  let settled = false;
  const result = clearHomePins(context, "home").finally(() => {
    settled = true;
  });
  const checked = assert.rejects(result, {
    message: "Could not clear pinned items or saved watches.",
  });
  await started;
  await setImmediate();
  assert.equal(settled, false);
  release();
  await checked;
  assert.deepEqual(keys.slice(0, 2).sort(), [
    "spook.pinnedDocuments:home",
    "spook.watch:home",
  ]);
  assert.match(keys[2], /^spook\.templatePins:/);
});
