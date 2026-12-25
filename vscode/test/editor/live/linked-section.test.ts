import assert from "node:assert/strict";
import test from "node:test";

import { documentSections } from "../../../src/editor/configuration/sections.ts";
import { templateFlows } from "../../../src/editor/configuration/template-flows.ts";
import { linkedSection } from "../../../src/editor/live/linked-section.ts";
import { fakeDocument } from "../../document.ts";

function project(text: string, marker: string, domain?: string) {
  const doc = fakeDocument(text);
  return linkedSection(
    doc,
    documentSections(doc, domain),
    text.indexOf(marker),
  );
}

test("project one automation with original columns, UTF-16 offsets and CRLF lines", () => {
  const text = [
    "# 👻",
    "script: !include scripts.yaml",
    "automation lights:",
    "  - alias: First",
    "    triggers: []",
    "    actions: []",
    "  - alias: Second",
    "    trigger: []",
    "    action: []",
  ].join("\r\n");
  const section = project(text, "Second");
  assert.ok(section);
  assert.equal(section.line, 6);
  assert.equal(section.start, text.indexOf("  - alias: Second"));
  assert.equal(
    section.text.indexOf("Second") + section.start,
    text.indexOf("Second"),
  );
  assert.equal(section.text.includes("First"), false);
  assert.equal(project(text, "scripts.yaml"), undefined);
});

test("project a packaged script, excluding unrelated tags and aliases", () => {
  const text = `homeassistant:
  packages:
    kitchen:
      script:
        first: &one
          sequence: []
        second: *one
        third:
          sequence:
            - condition: time
              after: 08:00`;
  assert.equal(project(text, "condition")?.line, 8);
});

test("skip only lines with different plain scalar interpretations in linked YAML", () => {
  const text = `night:
  sequence:
    - condition: time
      after: 12:00
    - condition: state
      state: [off, on]
    - condition: numeric_state
      above: 0120
    - condition: time
      before: 08:00
    - condition: time
      after: "21:30"
    - condition: state
      state: 'on'
    - condition: numeric_state
      above: 1e5`;
  assert.deepEqual(
    project(text, "sequence", "script")?.skipLines,
    new Set([2, 4, 6, 14]),
  );
});

test("skip malformed files, indirect YAML, mixed flow types and blueprints", () => {
  for (const text of [
    "script:\n  night:\n    sequence: invalid",
    "script: &shared\n  night:\n    sequence: []",
    "script: !custom\n  night:\n    sequence: []",
    "script:\n  <<: *base\n  night:\n    sequence: []",
    "script:\n  night:\n    sequence: !include other.yaml",
    "script:\n  night:\n    sequence: [*base]",
    "script:\n  night:\n    sequence: [{<<: *base}]",
    "script:\n  night:\n    sequence: [&step {delay: 1}]",
    "script:\n  night:\n    sequence: []\n    use_blueprint: {path: a.yaml}",
    "script:\n  night:\n    sequence: []\n    blueprint: {domain: script}",
    "script:\n  night:\n    sequence: []\n    triggers: []",
    "script:\n  night:\n    sequence: []\ninvalid",
    "automation:\n  triggers: []\n  actions: []\n  sequence: []",
  ])
    assert.equal(project(text, "sequence"), undefined, text);
});

test("reject synthetic template flows and stale sections", () => {
  let text = "template:\n  - triggers: []\n    actions: []\n    sensor: []";
  const doc = fakeDocument(() => text);
  const flows = templateFlows(doc, "root");
  assert.ok(flows.length);
  assert.equal(linkedSection(doc, flows, text.indexOf("triggers")), undefined);
  text = "sequence: []";
  doc.version++;
  const sections = documentSections(doc, "script");
  doc.version++;
  assert.equal(linkedSection(doc, sections, 0), undefined);
});
