import assert from "node:assert/strict";
import test from "node:test";

import {
  configuration,
  project,
} from "../../../../src/editor/configuration/project.ts";
import { automationDefinitions } from "../../../../src/editor/navigation/entities/automations.ts";
import { entityDefinitions } from "../../../../src/editor/navigation/entities/definitions.ts";

function definitions(
  text: string,
  area = "automation",
  path = "automations.yaml",
) {
  return automationDefinitions({ version: 1, getText: () => text }, area, path);
}

test("only top-level automation IDs define entities with exact UTF-16 scalar ranges", () => {
  const text = `# 🌙
- id: '0003'
  triggers: [{trigger: event, event_type: start, id: nested}]
  actions: [{action: demo.test, data: {id: ignored}}]
- {id: "12345678901234567895", trigger: [], action: []}
- {id: 123abc, use_blueprint: {path: example.yaml}}
- {id: '0003', triggers: [], actions: []}
- alias: No ID
  triggers: [{trigger: event, id: ignored}]
  actions: []`.replaceAll("\n", "\r\n");
  const items = entityDefinitions(
    { version: 1, getText: () => text },
    "automation",
    "automations.yaml",
  );
  assert.deepEqual(
    items.map(({ domain, platform, uniqueId, start, end }) => [
      domain,
      platform,
      uniqueId,
      text.slice(start, end),
    ]),
    [
      ["automation", "automation", "0003", "'0003'"],
      [
        "automation",
        "automation",
        "12345678901234567895",
        '"12345678901234567895"',
      ],
      ["automation", "automation", "123abc", "123abc"],
      ["automation", "automation", "0003", "'0003'"],
    ],
  );
  assert.equal(items[0].start, text.indexOf("'0003'"));
  assert.equal(items[3].start, text.lastIndexOf("'0003'"));
});

test("labeled automation sections work inside inline and included package layouts", () => {
  const row = "{id: porch, triggers: [], actions: []}";
  const section = "automation exterior: " + row;
  const packages = "room:\n  " + section;
  const home = "packages:\n  " + packages.replaceAll("\n", "\n  ");
  const root = "homeassistant:\n  " + home.replaceAll("\n", "\n  ");
  for (const [area, text] of [
    ["automation", row],
    ["root", section],
    ["package", section],
    ["packages", packages],
    ["homeassistant", home],
    ["root", root],
  ]) {
    const start = text.indexOf("porch");
    assert.deepEqual(
      definitions(text, area),
      [{ domain: "automation", uniqueId: "porch", start, end: start + 5 }],
      area,
    );
  }
  for (const area of [
    "script",
    "template",
    "dashboard",
    "fragment",
    "automation:named",
  ])
    assert.deepEqual(definitions(section, area), []);
  assert.deepEqual(definitions(section, "root", "room/secrets.yaml"), []);
});

test("project assigns automation ownership to direct and list includes only", async () => {
  const files: Record<string, string> = {
    [configuration]: `automation one: !include main.yaml
automation two: !include list.yaml
automation three:
  - !include from-root.yaml
other: !include unrelated.yaml`,
    "main.yaml": "id: first\ntriggers: []\nactions: !include steps.yaml",
    "list.yaml": "- !include from-list.yaml",
    "from-list.yaml": "{id: second, trigger: [], action: []}",
    "from-root.yaml": "{id: third, triggers: [], actions: []}",
    "steps.yaml": "- {id: skip, triggers: [], actions: []}",
    "unrelated.yaml": "{id: skip, triggers: [], actions: []}",
  };
  const data = await project({
    async read(path) {
      return files[path];
    },
    async list() {
      return Object.keys(files).map((name) => ({ name, directory: false }));
    },
  });
  assert.deepEqual(
    data.definitions.map(({ path, uniqueId }) => [path, uniqueId]).sort(),
    [
      ["from-list.yaml", "second"],
      ["from-root.yaml", "third"],
      ["main.yaml", "first"],
    ],
  );
});

test("skip malformed or ambiguous declarations and IDs rejected as strings by Home Assistant", () => {
  for (const id of [
    "''",
    "null",
    "true",
    "on",
    "12345678901234567895",
    "007",
    "2025-02-02",
    "12:30",
    "[one]",
    "!secret private",
    "&anchor hello",
    "*unknown",
    "'{{ name }}'",
    "|\n  multiline",
  ]) {
    assert.deepEqual(
      definitions("triggers: []\nactions: []\nid: " + id),
      [],
      id,
    );
  }
  for (const row of [
    "id: duplicate, id: second",
    "id: one, <<: *source",
    "id: x, trigger: []",
    "id: x, action: []",
  ]) {
    assert.deepEqual(
      definitions("- {" + row + ", triggers: [], actions: []}"),
      [],
      row,
    );
  }
  for (const text of [
    "- &shared {id: x, triggers: [], actions: []}",
    "- {id: x, triggers: [], actions: []}\n- [",
    "id: x\nplatform: state",
    "id: x\nsequence: []",
  ])
    assert.deepEqual(definitions(text), [], text);
});
