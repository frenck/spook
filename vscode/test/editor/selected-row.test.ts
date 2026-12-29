import assert from "node:assert/strict";
import test from "node:test";

import { selectedRow } from "../../src/editor/selected-row.ts";

test("the command of a row gets the one row that is selected", async () => {
  assert.equal(await selectedRow({ selection: ["A"] }), "A");
  assert.equal(await selectedRow({ selection: ["A", "B"] }), undefined);
});

test("a row selected while VS Code reads the list is found once it is there", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const view = { selection: [] as string[] };
  const next = async () => {
    t.mock.timers.tick(20);
    await Promise.resolve();
  };

  const found = selectedRow(view);
  await next();
  view.selection = ["A"];
  await next();
  assert.equal(await found, "A");

  view.selection = [];
  const gone = selectedRow(view);
  for (let i = 0; i < 50; i++) await next();
  assert.equal(await gone, undefined);
});
