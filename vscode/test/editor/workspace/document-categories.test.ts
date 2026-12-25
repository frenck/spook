import assert from "node:assert/strict";
import test from "node:test";

import type { Remote } from "../../../src/connection/session.ts";
import { documentCategories } from "../../../src/editor/workspace/document-categories.ts";

function home(
  request: () => Promise<unknown>,
  capabilities = ["automation.open", "editor.categories"],
) {
  return { client: { request, result: { capabilities } } } as unknown as Remote;
}

test("unavailable category support degrades to a flat list", async () => {
  let requested = false;
  const failing = async () => {
    requested = true;
    throw new Error("offline");
  };
  assert.equal((await documentCategories(home(failing, []))).size, 0);
  assert.equal(requested, false);
  assert.equal((await documentCategories(home(failing))).size, 0);
  assert.equal(requested, true);
  assert.equal((await documentCategories(home(async () => ({})))).size, 0);
});

test("accept only assigned automations and scripts with usable names and stable IDs", async () => {
  const row = {
    entity_id: "automation.hall",
    category_id: "01X",
    name: "  Hallway\nlights  ",
  };
  const map = await documentCategories(
    home(async () => [
      null,
      {},
      row,
      { ...row, entity_id: "scene.hall" },
      { ...row, entity_id: "automation.bad", category_id: "../" },
      { ...row, entity_id: "automation.unassigned", name: " " },
    ]),
  );
  assert.deepEqual(
    [...map],
    [["automation.hall", { id: "01X", name: "Hallwaylights" }]],
  );
});
