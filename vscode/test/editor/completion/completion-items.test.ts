import assert from "node:assert/strict";
import test from "node:test";

import { parse } from "yaml";

import { fieldItem } from "../../../src/editor/completion/completion-items.ts";

test("insert case-sensitive inputs as string keys under both YAML schemas", () => {
  for (const id of ["roomName", "Yes", "OFF", "Null", "01", "True"]) {
    const item = fieldItem({ id, required: true });
    assert.equal(item.label, id);
    if (id === "roomName") assert.equal(item.insertText, "roomName: ");
    for (const version of ["1.1", "1.2"] as const) {
      const result = parse(item.insertText + "kitchen", {
        version,
        mapAsMap: true,
      });
      assert.equal(result.get(id), "kitchen");
    }
  }
});
