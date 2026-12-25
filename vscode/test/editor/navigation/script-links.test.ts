import assert from "node:assert/strict";
import test from "node:test";

import { sections } from "../../../src/editor/configuration/sections.ts";
import { configurationIndex } from "../../../src/editor/navigation/configuration-symbols.ts";
import {
  scriptNavigation,
  scriptPosition,
} from "../../../src/editor/navigation/script-links.ts";
import { scriptIdentities } from "../../../src/editor/scripts/identities.ts";

function scriptLinks(text: string, domain?: string) {
  return configurationIndex(text, domain, "example.yaml", false).scripts;
}

test("package definitions and nested calls retain literal UTF-16 ranges", () => {
  const text = `# 👻
script living:
  'arrival':
    sequence:
      - choose:
          - conditions: []
            sequence:
              - service: "script.lights"
  lights: !include bulbs.yaml
homeassistant:
  packages:
    night:
      automation evening:
        - actions:
            - action: script.turn_on
              target:
                entity_id: [script.arrival, 'script.lights', light.lamp]
`.replaceAll("\n", "\r\n");
  assert.deepEqual(
    scriptLinks(text).map(({ id, definition, start, end }) => [
      id,
      definition,
      text.slice(start, end),
    ]),
    [
      ["script.arrival", true, "arrival"],
      ["script.lights", false, "script.lights"],
      ["script.lights", true, "lights"],
      ["script.arrival", false, "script.arrival"],
      ["script.lights", false, "script.lights"],
    ],
  );
});

test("supports lists, dictionaries, blueprint instances and individual included scripts", () => {
  const text = "sequence:\n  - action: script.first\n";
  assert.deepEqual(
    scriptLinks(text, "script").map((l) => l.id),
    ["script.first"],
  );
  assert.deepEqual(
    scriptLinks(
      "first:\n  use_blueprint: {path: test.yaml}\nsecond:\n  sequence: []",
      "script",
    ).map((l) => l.id),
    ["script.first", "script.second"],
  );
  const list = `- action:
    - action: script.second
- actions:
    - service: script.turn_off
      data:
        entity_id: script.first
`;
  assert.deepEqual(
    scriptLinks(list, "automation").map((l) => l.id),
    ["script.second", "script.first"],
  );
  assert.deepEqual(scriptLinks(list, "template"), []);
});

test("ignore lookalikes, dynamic data, aliases, and ambiguous YAML", () => {
  const text = `variables:
  action: &name script.hidden
sequence:
  - action: *name
  - action: !secret script.hidden
  - service: "{{ 'script.hidden' }}"
  - action: script.reload
  - action: script.turn_on
    target:
      entity_id: !input script.hidden
  - action: notify.send_message
    data:
      action: script.hidden
      sequence:
        - action: script.hidden
  - action: script.first
    service: script.second
`;
  assert.deepEqual(scriptLinks(text, "script"), []);
  assert.deepEqual(
    scriptLinks("first: {sequence: []}\nfirst: {sequence: []}", "script"),
    [],
  );
  assert.deepEqual(scriptLinks("script: [", "script"), []);
});

test("line counter maps script keys and calls for other files", () => {
  const [definition, call] = scriptLinks(
    "night:\n  sequence:\n    - action: script.start\n",
    "script",
  );
  assert.deepEqual(definition.from, { line: 1, col: 1 });
  assert.deepEqual(call.from, { line: 3, col: 15 });
});

test("local script suggestions preserve quotes and target the nested action only", () => {
  for (const key of ["action", "service"]) {
    const text = `# 👻
automation:
  - alias: Lights
    actions:
      - if: []
        then:
          - ${key}: 'script.arrival' # keep
`.replaceAll("\n", "\r\n");
    const span = scriptPosition(
      text,
      sections(text, undefined),
      text.indexOf("arrival"),
    );
    assert.equal(span?.kind, "action");
    assert.equal(text.slice(span.start, span.end), "script.arrival");
  }
});

test("offer scripts in target lists and exclude existing IDs", () => {
  for (const action of ["turn_on", "turn_off", "toggle"]) {
    const text = `evening:
  sequence:
    - action: script.${action}
      target:
        entity_id: [script.first, "script."]
`;
    const span = scriptPosition(
      text,
      sections(text, "script"),
      text.lastIndexOf("script.") + 7,
    );
    assert.equal(span?.kind, "entity");
    assert.deepEqual(span.existing, ["script.first"]);
    assert.equal(text.slice(span.start, span.end), "script.");
  }
});

test("complete empty actions but never unrelated or dynamic values", () => {
  const text = "- actions:\n    - action: ";
  assert.equal(
    scriptPosition(text, sections(text, "automation"), text.length)?.kind,
    "action",
  );
  for (const row of [
    "action: !secret ",
    "action: light.turn_on\n      target:\n        entity_id: ",
    "action: script.reload\n      data:\n        entity_id: ",
    "action: !input script.turn_on\n      target:\n        entity_id: ",
    "action: notify.test\n      data:\n        action: ",
  ]) {
    const value = "- actions:\n    - " + row + "script.";
    assert.equal(
      scriptPosition(value, sections(value, "automation"), value.length),
      undefined,
    );
  }
});

const file = "configuration.yaml";
const scripts = `script:
  first: {sequence: []}
  second: {sequence: []}
automation:
  - actions:
      - action: script.first
      - action: script.second
      - action: script.turn_on
        target: {entity_id: script.second}
      - action: script.turn_off
        data: {entity_id: script.second}
      - action: script.toggle
        entity_id: [script.second]
      - stop: "{{ states('script.second') }}"
    triggers:
      - trigger: state
        entity_id: script.second`;

function navigation() {
  const links = scriptNavigation();
  const index = configurationIndex(scripts, undefined, file, false);
  links.add(file, index.scripts, index.entities, index.lines);
  return links;
}

const renamed = {
  entity_id: "script.second",
  script_key: "first",
  ownership: "file",
};

test("mark only entity slots, keeping call and launch indexes distinct", () => {
  const links = navigation();
  assert.equal(links.at(file, 0), undefined);
  assert.equal(links.at(file, scripts.indexOf("first:"))?.definition, true);
  assert.equal(links.at(file, scripts.indexOf("first:"))?.entity, undefined);
  assert.deepEqual(
    [...scripts.matchAll(/script\.second/g)].map(
      (match) => links.at(file, match.index)?.entity,
    ),
    [undefined, true, true, true, true, true],
  );
  assert.deepEqual(
    scriptLinks(scripts)
      .filter((link) => !link.definition)
      .map(({ invokes, launch, entity }) => [invokes, launch, entity]),
    [
      [true, undefined, undefined],
      [true, undefined, undefined],
      [true, true, true],
      [false, undefined, true],
      [false, undefined, true],
    ],
  );
});

test("ownership resolves renamed entities without redirecting same-name actions or declarations", () => {
  const links = navigation();
  const ids = scriptIdentities([renamed]);
  const direct = scripts.indexOf("script.second");
  const read = scripts.lastIndexOf("script.second");
  assert.deepEqual(
    links
      .locations(file, direct, "definition", ids)
      .map((hit) => hit.start.line),
    [3],
  );
  assert.deepEqual(
    links.locations(file, read, "definition", ids).map((hit) => hit.start.line),
    [2],
  );
  assert.deepEqual(
    links
      .references("script.second", undefined, ids)
      .map((hit) => hit.start.line),
    [7],
  );
  const refs = links.references("script.first", "references", ids);
  assert.deepEqual(
    refs.map((hit) => hit.start.line),
    [6, 9, 11, 13, 14, 17],
  );
  for (const match of [...scripts.matchAll(/script\.second/g)].slice(1))
    assert.deepEqual(
      links.locations(file, match.index, "references", ids),
      refs,
    );
  assert.equal(
    links.locations(file, scripts.indexOf("first:"), "all", ids).length,
    7,
  );
  assert.deepEqual(
    links.locations(file, read, "definition").map((hit) => hit.start.line),
    [3],
  );
  assert.equal(links.references("script.second").length, 6);
});

test("unknown and ambiguous ownership drops only entity links", () => {
  const links = navigation();
  const read = scripts.lastIndexOf("script.second");
  for (const rows of [
    [],
    [renamed, { ...renamed, entity_id: "script.another" }],
    [renamed, { ...renamed, script_key: "second" }],
  ]) {
    const ids = scriptIdentities(rows);
    assert.deepEqual(links.locations(file, read, "all", ids), []);
    assert.deepEqual(
      links.references("script.first", "all", ids).map((hit) => hit.start.line),
      [2, 6],
    );
    assert.deepEqual(
      links
        .references("script.second", "all", ids)
        .map((hit) => hit.start.line),
      [3, 7],
    );
  }
  const unchanged = scriptIdentities([{ ...renamed, script_key: "second" }]);
  assert.deepEqual(
    links.references("script.second", "all", unchanged),
    links.references("script.second", "all"),
  );
});
