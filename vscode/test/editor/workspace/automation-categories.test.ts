import assert from "node:assert/strict";
import test from "node:test";
import type { Remote } from "../../../src/connection/session.ts";
import { automationCategories } from "../../../src/editor/workspace/automation-categories.ts";

function home(
  request: () => Promise<unknown>,
  capabilities = ["automation.categories"],
) {
  return { client: { request, result: { capabilities } } } as unknown as Remote;
}

test("unavailable category support degrades to a flat list", async () => {
  let requested = false;
  const failing = async () => {
    requested = true;
    throw new Error("offline");
  };
  assert.equal((await automationCategories(home(failing, []))).size, 0);
  assert.equal(requested, false);
  assert.equal((await automationCategories(home(failing))).size, 0);
  assert.equal(requested, true);
  assert.equal((await automationCategories(home(async () => ({})))).size, 0);
});

test("accept only assigned automations with usable names and stable IDs", async () => {
  const row = {
    entity_id: "automation.hall",
    category_id: "01X",
    name: "  Hallway\nlights  ",
  };
  const map = await automationCategories(
    home(async () => [
      null,
      {},
      row,
      { ...row, entity_id: "script.hall" },
      { ...row, entity_id: "automation.bad", category_id: "../" },
      { ...row, entity_id: "automation.unassigned", name: " " },
    ]),
  );
  assert.deepEqual(
    [...map],
    [["automation.hall", { id: "01X", name: "Hallwaylights" }]],
  );
});
