import assert from "node:assert/strict";
import test from "node:test";
import { configurationIndex } from "../../../src/editor/navigation/configuration-symbols.ts";

function configurationSymbols(...args: Parameters<typeof configurationIndex>) {
  return configurationIndex(...args).symbols;
}

test("automation list positions use UTF-16 columns and preserve numeric-looking IDs", () => {
  const text =
    '# 👻\r\n- {id: 0012, description: 👻, alias: "Dusk", actions: []}\r\n- id: 0004\r\n  use_blueprint: {path: demo.yaml}';
  assert.deepEqual(configurationSymbols(text, "automation", "a.yaml", false), [
    {
      kind: "automation",
      name: "Dusk",
      start: text.indexOf("{id"),
      end: text.indexOf("}") + 1,
      id: "0012",
      line: 1,
      column: text.split("\r\n")[1].indexOf('"Dusk"'),
    },
    {
      kind: "automation",
      name: "0004",
      start: text.indexOf("id: 0004"),
      end: text.length,
      id: "0004",
      line: 2,
      column: 6,
    },
  ]);
});

test("script dictionaries use key IDs while named includes use their filename", () => {
  const text =
    "night:\n  alias: Night mode\n  sequence: []\nmorning: !include morning.yaml";
  assert.deepEqual(
    configurationSymbols(text, "script", "scripts.yaml", false),
    [
      {
        kind: "script",
        name: "Night mode",
        start: 0,
        end: text.indexOf("\nmorning"),
        id: "script.night",
        line: 1,
        column: 9,
      },
      {
        kind: "script",
        name: "script.morning",
        start: text.indexOf("morning"),
        end: text.length,
        id: "script.morning",
        line: 3,
        column: 0,
      },
    ],
  );
  assert.deepEqual(
    configurationSymbols(
      "alias: Hello\nsequence: []",
      "script",
      "rooms/door.yaml",
      true,
    ),
    [
      {
        kind: "script",
        name: "Hello",
        start: 0,
        end: "alias: Hello\nsequence: []".length,
        id: "script.door",
        line: 0,
        column: 7,
      },
    ],
  );
  assert.deepEqual(
    configurationSymbols(
      "alias: Hello\nsequence: []",
      "script",
      "rooms/door.yaml",
      false,
    ),
    [
      {
        kind: "script",
        name: "Hello",
        start: 0,
        end: "alias: Hello\nsequence: []".length,
        line: 0,
        column: 7,
      },
    ],
  );
});

test("only recognize supported root domains and inline packages", () => {
  const text = `automation morning:
  alias: Dawn
  actions: []
homeassistant:
  packages:
    kitchen:
      script extra:
        breakfast:
          sequence: []
other:
  automation:
    alias: Unrelated
`;
  assert.deepEqual(
    configurationSymbols(text, undefined, "configuration.yaml", false).map(
      (s) => s.name,
    ),
    ["Dawn", "script.breakfast"],
  );
  assert.deepEqual(
    configurationSymbols(text, "template", "other.yaml", false),
    [],
  );
});

test("ignore indirect labels, templates, malformed documents and duplicate keys", () => {
  const text = `- alias: !secret private_name
- alias: !input field
- alias: "{{ do_not_render }}"
- alias: &name Visible
- alias: *name
- !include elsewhere.yaml
`;
  assert.deepEqual(
    configurationSymbols(text, "automation", "a.yaml", false).map(
      (s) => s.name,
    ),
    ["Visible"],
  );
  for (const invalid of ["alias: [broken", "alias: one\nalias: two"])
    assert.deepEqual(
      configurationSymbols(invalid, "automation", "a.yaml", false),
      [],
    );
});
