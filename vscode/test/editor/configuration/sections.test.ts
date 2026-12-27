import assert from "node:assert/strict";
import test from "node:test";

import { parse } from "yaml";

import {
  checkSectionEdit,
  configurationYaml,
  documentSections,
  sectionMapping,
  sections,
} from "../../../src/editor/configuration/sections.ts";
import { fakeDocument } from "../../document.ts";

test("automation list sections preserve columns and UTF-16 offsets across CRLF", () => {
  const text = [
    "# 👻",
    "- alias: Upstairs",
    "  actions:",
    "    - action: light.turn_on",
    "      data:",
    "        ",
    "- alias: Downstairs",
    "  actions: []",
  ].join("\r\n");
  const [first, second] = sections(text, "automation");
  assert.equal(first.start, text.indexOf("- alias"));
  assert.equal(first.end, text.indexOf("\r\n- alias: Downstairs"));
  assert.equal(
    first.text.indexOf("light.") + first.start,
    text.indexOf("light."),
  );
  assert.equal(first.text.length, first.end - first.start);
  assert.equal(parse(first.text).actions[0].action, "light.turn_on");
  assert.equal(parse(second.text).alias, "Downstairs");
  assert.equal(second.end, text.length);
});

test("labeled domains and nested packages isolate script dictionaries and automations", () => {
  const text = `automation lights:
  - alias: Lights
    actions: []
script:
  first:
    sequence: []
  second:
    sequence:
      - action: script.first
homeassistant:
  packages:
    climate:
      automation:
        alias: Climate
        actions: []
other:
  script:
    ignored:
      sequence: []
`;
  const found = sections(text, undefined);
  assert.deepEqual(
    found.map((s) => s.kind),
    ["automation", "script", "script", "automation"],
  );
  assert.deepEqual(
    found.map((s) => parse(s.text)),
    [
      { alias: "Lights", actions: [] },
      { sequence: [] },
      { sequence: [{ action: "script.first" }] },
      { alias: "Climate", actions: [] },
    ],
  );
});

test("single includes, blueprint definitions and incomplete field names retain their scope", () => {
  for (const [kind, text] of [
    [
      "automation",
      "actions:\n  - action: notify.send_message\n    data:\n      mes",
    ],
    [
      "script",
      "blueprint:\n  domain: script\nsequence:\n  - action: !input name\n",
    ],
    ["script", "sequence:\n  - action: script.test\n    data:\n      "],
    ["script", "use_blueprint:\n  path: local/script.yaml\n"],
  ])
    assert.deepEqual(sections(text, kind), [
      { kind, text, start: 0, end: text.length },
    ]);
});

test("skip ambiguous or unrelated mappings and references", () => {
  for (const [kind, text] of [
    ["automation", "- alias: foo\n  alias: bar"],
    ["automation", "- alias: 'unclosed\n- alias: next"],
    ["automation", "- !include another.yaml"],
    ["script", "!include other.yaml"],
    ["template", "sequence: []"],
  ])
    assert.deepEqual(sections(text, kind), []);
  assert.deepEqual(sections("alias: Test\nactions: []", undefined), []);
});

test("do not project a script root shared with other sections", () => {
  assert.deepEqual(
    sections(
      "script:\n  night: &shared\n    sequence: []\n  day: *shared\n",
      undefined,
    ),
    [],
  );
});

test("one syntax tree follows open edits and changing include domains", () => {
  let text = "# 👻\r\n- alias: Welcome\r\n  actions: []";
  const doc = fakeDocument(() => text);
  const items = documentSections(doc, "automation");
  assert.equal(documentSections(doc, "automation"), items);
  assert.equal(sectionMapping(items[0]), configurationYaml(doc).get(0, true));
  assert.deepEqual(documentSections(doc, "script"), []);
  assert.equal(documentSections(doc, "automation").length, 1);
  text += "\r\n  actions: []";
  doc.version++;
  const [duplicate] = configurationYaml(doc).errors;
  assert.equal(duplicate.code, "DUPLICATE_KEY");
  assert.equal(duplicate.pos[0], text.lastIndexOf("actions"));
  assert.deepEqual(documentSections(doc, "automation"), []);
});

test("configuration syntax accepts Home Assistant tags without resolving them", () => {
  const doc = fakeDocument(
    "a: !secret example\nb: !include foo.yaml\nc: !input delay\nd: !env_var ADDRESS",
  );
  assert.deepEqual(configurationYaml(doc).errors, []);
  doc.version++;
  doc.getText = () => "triggers: [";
  assert.ok(configurationYaml(doc).errors.length);
});

test("section edit checks isolate tags and anchored parents across versions", () => {
  let text = `automation:
  - alias: First
    actions: []
  - alias: !secret title
    actions: []
  - alias: Third
    actions: []
script: &shared
  hello:
    sequence: []
  world:
    sequence: []
automation last:
  - alias: Last
    actions: []
`;
  const doc = fakeDocument(() => text);
  const items = documentSections(doc);
  assert.equal(items.length, 6);
  for (const index of [1, 3, 4])
    assert.throws(
      () => checkSectionEdit(doc, items[index]),
      /anchored or tagged/,
    );
  for (const index of [0, 2, 5]) checkSectionEdit(doc, items[index]);
  text = text.replace("!secret ", "").replace("&shared", "");
  doc.version++;
  for (const item of documentSections(doc)) checkSectionEdit(doc, item);
  text = "actions: [";
  doc.version++;
  assert.throws(() => checkSectionEdit(doc, items[0]), /YAML errors/);
});
