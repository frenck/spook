import assert from "node:assert/strict";
import test from "node:test";

import { instructionTopics } from "../../../src/editor/configuration/instruction-topics.ts";
import type { ConfigurationSource } from "../../../src/editor/configuration/workspace.ts";
import { fakeDocument } from "../../document.ts";

function classify(
  text: string,
  area?: string,
  domain?: string,
  path = "hallway.yaml",
) {
  let reads = 0;
  const classify = instructionTopics(
    fakeDocument(() => {
      reads++;
      return text;
    }),
    {
      path,
      data: {
        area: () => area,
        domain: () => domain,
      } as unknown as ConfigurationSource["data"],
    },
  );
  const initial = reads;
  return (needle: string) => {
    const offset = text.indexOf(needle);
    assert.ok(offset >= 0);
    const value = classify(offset);
    assert.equal(reads, initial);
    return value;
  };
}
test("a mixed root uses real integration keys, including inline packages and labeled sections", () => {
  const text = `homeassistant:
  packages:
    kitchen:
      script:
        morning:
          sequence: []
      template:
        - sensor: []
automation hall:
  - triggers: []
    actions:
      - action: light.turn_on
        data:
          script: foobar
scene:
  - name: Example
input_boolean:
  guest:
`;
  const at = classify(text, "root");
  assert.equal(at("kitchen"), "packages");
  assert.equal(at("morning"), "packages script");
  assert.equal(at("sensor"), "packages template");
  assert.equal(at("automation hall"), "packages automation");
  assert.equal(at("foobar"), "packages automation");
  assert.equal(at("Example"), "packages scene");
  assert.equal(at("guest"), "packages");
});
test("use include ownership, with blueprint definitions taking precedence", () => {
  for (const topic of ["automation", "script", "template"]) {
    assert.equal(classify("[]", topic, topic)("[]"), topic);
    assert.equal(
      classify(
        "[]",
        topic,
        topic,
        "blueprints/" + topic + "/local/test.yaml",
      )("[]"),
      "blueprint",
    );
  }
  assert.equal(classify("[]", "scene")("[]"), "scene");
  assert.equal(classify("[]", "dashboard")("[]"), "dashboard");
  assert.equal(
    classify(
      "automation: []",
      undefined,
      undefined,
      "automations.yaml",
    )("automation"),
    "",
  );
  assert.equal(classify("automation: [", "root")("automation"), "packages");
});
test("named packages and merged package collections preserve distinct nesting", () => {
  const body = "script:\n  custom:\n    sequence: []";
  assert.equal(classify(body, "package")("custom"), "packages script");
  assert.equal(
    classify("room:\n  " + body.replaceAll("\n", "\n  "), "packages")("custom"),
    "packages script",
  );
  assert.equal(
    classify("custom:\n  script: []", "package")("script"),
    "packages",
  );
});
