import assert from "node:assert/strict";
import test from "node:test";
import { auditTargets } from "../../../src/editor/targets/target-audit.ts";
import { targetRegistry } from "../../../src/editor/targets/target-registry.ts";
import type { SearchFile } from "../../../src/editor/search/home-search.ts";

const inventory = {
  registry: targetRegistry({ entities: [{ id: "sensor.idle" }] }),
  states: new Map(),
};
function card(key: string, id: string): SearchFile {
  return {
    ref: { kind: "dashboard", id: key },
    key,
    text:
      "views:\r\n  - cards:\r\n      - type: entity\r\n        entity: '" +
      id +
      "'\r\n",
  };
}

test("audit uses open buffers and puts repairs before availability notes", async () => {
  const saved = {
    files: [card("first", "sensor.missing"), card("second", "sensor.dead")],
    truncated: true,
  };
  const result = await auditTargets(
    saved,
    [card("first", "sensor.idle"), { ...card("third", ""), text: "[" }],
    inventory,
    () => false,
  );
  assert.equal(result?.skipped, 1);
  assert.equal(result?.truncated, true);
  assert.deepEqual(
    result?.findings.map(({ issue, line, column }) => [
      issue.status,
      issue.ref.id,
      line,
      column,
    ]),
    [
      ["missing", "sensor.dead", 3, 17],
      ["inactive", "sensor.idle", 3, 17],
    ],
  );
});
test("cancelled audits do not report stale results", async () => {
  assert.equal(
    await auditTargets(
      { files: [card("first", "light.lamp")], truncated: false },
      [],
      inventory,
      () => true,
    ),
    undefined,
  );
});
