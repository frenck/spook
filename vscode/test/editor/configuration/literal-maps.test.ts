import assert from "node:assert/strict";
import test from "node:test";

import { isMap, parseDocument } from "yaml";

import { literalMaps } from "../../../src/editor/configuration/literal-maps.ts";

test("ambiguous containers hide descendants but preserve independent siblings", () => {
  const doc = parseDocument(`
actions:
  - &shared { data: { hidden: anchored } }
  - <<: *shared
    data: { hidden: merge }
  - "{{ key }}": { hidden: template }
  - "[[ key ]]": { hidden: substitution }
  - data: !!seq [{ hidden: tagged }]
  - data: &items [{ hidden: shared }]
  - data: { visible: true }
`);
  assert.deepEqual(doc.errors, []);
  assert.ok(isMap(doc.contents));
  const maps = literalMaps(doc.contents);
  assert.ok(maps.has(doc.contents));
  assert.ok(Array.from(maps).some((map) => map.has("visible")));
  assert.ok(!Array.from(maps).some((map) => map.has("hidden")));
});
