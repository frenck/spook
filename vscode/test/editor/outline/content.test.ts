import assert from "node:assert/strict";
import test from "node:test";
import type { CompletionSource } from "../../../src/editor/completion/source.ts";
import { covers, readContent } from "../../../src/editor/outline/content.ts";
import type { OutlineItem } from "../../../src/editor/navigation/outline-item.ts";

function source(overrides: Partial<CompletionSource>): CompletionSource {
  return { text: "", start: 0, current: () => true, ...overrides };
}

function names(items: OutlineItem[]): string[] {
  return items.flatMap((item) => [item.name, ...names(item.children)]);
}

const automation = `alias: Arrival
triggers:
  - trigger: state
    entity_id: binary_sensor.door
actions:
  - action: script.turn_on
    target:
      entity_id: script.welcome
  - action: light.turn_on
    target:
      entity_id: light.hall
`;

test("a managed automation reads structure and entities", () => {
  const content = readContent(source({ text: automation, kind: "automation" }));

  assert.deepEqual(names(content.structure).slice(0, 2), ["Triggers", "state"]);
  assert.deepEqual(content.uses?.map(({ id }) => id).sort(), [
    "binary_sensor.door",
    "light.hall",
    "script.welcome",
  ]);

  const [door] = content.uses!.filter(({ id }) => id === "binary_sensor.door");
  assert.equal(
    automation.slice(door.start, door.start + door.id.length),
    door.id,
  );
  assert.equal(content.blueprint, undefined);
});

test("a blueprint instance points at its blueprint file", () => {
  const text = `alias: Arrival
use_blueprint:
  path: frenck/arrival.yaml
  input:
    door: binary_sensor.door
`;
  const content = readContent(source({ text, kind: "automation" }));

  assert.equal(content.blueprint?.path, "frenck/arrival.yaml");
  assert.equal(
    text.slice(content.blueprint!.start, content.blueprint!.end),
    "frenck/arrival.yaml",
  );
  const [door] = content.blueprint!.inputs;
  assert.equal(door.name, "door");
  assert.equal(door.value, "binary_sensor.door");
  assert.equal(text.slice(door.start, door.end), "door");
});

test("blueprint inputs summarise their values and select inside quotes", () => {
  const text = `use_blueprint:
  path: "frenck/arrival.yaml"
  input:
    "door": binary_sensor.door
    lights:
      - light.hall
      - light.porch
    options:
      fade: 2
    delay:
    enabled: true
`;
  const { blueprint } = readContent(source({ text, kind: "automation" }));

  assert.equal(
    text.slice(blueprint!.start, blueprint!.end),
    "frenck/arrival.yaml",
  );
  assert.deepEqual(
    blueprint!.inputs.map(({ name, value, start, end }) => [
      name,
      value,
      text.slice(start, end),
    ]),
    [
      ["door", "binary_sensor.door", "door"],
      ["lights", "2 items", "lights"],
      ["options", "1 key", "options"],
      ["delay", undefined, "delay"],
      ["enabled", "true", "enabled"],
    ],
  );
});

test("a linked blueprint instance reports its inputs inside the whole file", () => {
  const file = `- alias: First
  triggers: []
- alias: Second
  use_blueprint:
    path: frenck/arrival.yaml
    input:
      door: binary_sensor.door
`;
  const start = file.indexOf("- alias: Second");
  const { blueprint } = readContent(
    source({
      text: file.slice(start).replace("- ", "  "),
      start,
      kind: "automation",
      documentEntities: () => [],
    }),
  );

  assert.equal(
    file.slice(blueprint!.start, blueprint!.end),
    "frenck/arrival.yaml",
  );
  const [door] = blueprint!.inputs;
  assert.equal(file.slice(door.start, door.end), "door");
});

test("a use_blueprint that is not an instance is not a blueprint", () => {
  const text = `use_blueprint:
  path: "{{ path }}"
`;
  const content = readContent(source({ text, kind: "automation" }));

  assert.equal(content.blueprint, undefined);
});

test("a dashboard lists views and cards without a blueprint", () => {
  const text = `views:
  - title: Home
    cards:
      - type: entities
        entities:
          - light.hall
`;
  const content = readContent(source({ text, kind: "dashboard" }));

  assert.deepEqual(names(content.structure), [
    "Home",
    "Entities",
    "light.hall",
  ]);
  assert.equal(content.blueprint, undefined);
});

test("YAML errors leave the entities unread but keep the outline", () => {
  const text = `triggers:
  - trigger: state
    entity_id: [light.hall
actions: []
`;
  const content = readContent(source({ text, kind: "automation" }));

  assert.equal(content.uses, undefined);
  assert.ok(content.structure.length);
});

test("a linked section reports offsets inside the whole file", () => {
  const file = `- alias: First
  triggers: []
- alias: Second
  triggers:
    - trigger: state
      entity_id: light.hall
`;
  // A section keeps its columns, with the list dash blanked out.
  const start = file.indexOf("- alias: Second");
  const content = readContent(
    source({
      text: file.slice(start).replace("- ", "  "),
      start,
      kind: "automation",
      documentEntities: () => {
        throw new Error("The section already knows its entities.");
      },
    }),
  );
  assert.equal(content.title, "Second");

  const [trigger] = content.structure;
  assert.equal(trigger.name, "Triggers");
  assert.equal(
    file.slice(trigger.selectionStart, trigger.selectionEnd),
    "triggers",
  );
  const [light] = content.uses!;
  assert.equal(
    file.slice(light.start, light.start + light.id.length),
    "light.hall",
  );
});

test("a linked file outside any section falls back to its entity index", () => {
  const uses = [{ id: "light.hall", start: 12 }];
  const content = readContent(
    source({ text: "homeassistant: {}", documentEntities: () => uses }),
  );

  assert.deepEqual(content.structure, []);
  assert.deepEqual(content.uses, uses);
});

test("a section covers its own range and a fallback covers nothing", () => {
  const section = source({
    text: "x".repeat(10),
    start: 20,
    kind: "automation",
    documentEntities: () => [],
  });
  assert.ok(covers(section, 20));
  assert.ok(covers(section, 30));
  assert.ok(!covers(section, 19));
  assert.ok(!covers(section, 31));
  assert.ok(!covers({ ...section, kind: undefined }, 25));
});

test("dashboard roles point to their own labels in a linked file", () => {
  const prefix = "# 🌤\ufe0f\r\n";
  const text = `views:
  - title: Upstairs
    subview: true
    type: sections
    header:
      card: { type: markdown, title: Welcome }
    badges: [sensor.temperature]
    sections:
      - type: grid
        cards:
          - type: vertical-stack
            cards:
              - type: conditional
                card: { type: heading, heading: Weather }
    sidebar:
      sections:
        - type: grid
          title: Lights
          cards: [{ type: tile, entity: light.desk }]
`.replaceAll("\n", "\r\n");
  const { structure } = readContent(
    source({
      text,
      start: prefix.length,
      kind: "dashboard",
      documentEntities: () => [],
    }),
  );
  const [view] = structure;
  const [header, badge, section, sidebar] = view.children;
  const [stack] = section.children;
  const [conditional] = stack.children;
  const rows = [
    view,
    header,
    badge,
    section,
    stack,
    conditional,
    conditional.children[0],
    sidebar,
    sidebar.children[0],
  ];
  assert.deepEqual(
    rows.map((item) => [
      item.name,
      item.detail,
      (prefix + text).slice(item.selectionStart, item.selectionEnd),
    ]),
    [
      ["Upstairs", "Subview · sections", "Upstairs"],
      ["Header › Welcome", "Card · markdown", "Welcome"],
      ["sensor.temperature", "Badge", "sensor.temperature"],
      ["Section 1", "grid", "grid"],
      ["Vertical stack", "Card", "vertical-stack"],
      ["Conditional", "Card", "conditional"],
      ["Weather", "Card · heading", "Weather"],
      ["Sidebar › Lights", "Section · grid", "Lights"],
      ["light.desk", "Card · tile", "light.desk"],
    ],
  );
});

test("custom options and strategy layouts cannot invent children or entity uses", () => {
  const text = `views:
  - title: Home
    cards:
      - type: custom:widget
        name: Weather
        cards: [{ type: tile, entity: light.hidden }]
        entities: [sensor.hidden]
        value: "{{ states('sensor.fake') }}"
      - type: tile
        name: vertical-stack
        entity: light.desk
  - title: Generated
    strategy: { type: custom:layout }
    cards: [{ type: tile, entity: light.hidden }]
`;
  const content = readContent(source({ text, kind: "dashboard" }));
  assert.deepEqual(names(content.structure), [
    "Home",
    "Weather",
    "vertical-stack",
  ]);
  assert.deepEqual(content.uses, [
    { id: "light.desk", start: text.indexOf("light.desk") },
  ]);
});

test("script blueprint inputs ignore copied text and ambiguous definitions", () => {
  const text = `blueprint:
  name: Lamp
  domain: script
  input:
    lamp: {}
sequence:
  - action: light.toggle
    target: {entity_id: !input lamp}
    alias: "!input lamp"
`;
  const inputs = (text: string, kind: "script" | "automation" = "script") =>
    readContent(source({ text, kind, documentEntities: () => [] }))
      .declarations;
  assert.equal(inputs(text)?.[0].refs?.length, 1);
  assert.equal(inputs(text, "automation"), undefined);
  assert.equal(
    inputs(
      text.replace(
        "    lamp: {}",
        "    lamp: {}\n    other: {input: {lamp: {}}}",
      ),
    ),
    undefined,
  );
});

test("linked blueprint dependencies merge confirmed inputs and template uses within the selected section", () => {
  const file = `- alias: Outside
  use_blueprint:
    path: example/one.yaml
    input: {door: binary_sensor.other}
- alias: Arrival
  use_blueprint:
    path: example/two.yaml
    input:
      door: 'binary_sensor.door'
      message: "{{ states('sensor.room') }}"
      target: {entity_id: [light.hall, light.hall]}
      entity_id: light.text
- alias: Later
  use_blueprint:
    path: example/three.yaml
    input: {door: binary_sensor.later}
`.replaceAll("\n", "\r\n");
  const start = file.indexOf("- alias: Arrival");
  const end = file.indexOf("- alias: Later");
  const hit = (id: string, offset = 0) => ({
    id,
    start: file.indexOf(id, offset),
  });
  const lamp = hit("light.hall");
  const second = hit("light.hall", lamp.start + 1);
  const { uses } = readContent(
    source({
      text: file.slice(start, end).replace("- ", "  "),
      kind: "automation",
      start,
      documentEntities: () => [hit("light.text")],
      blueprintEntities: () => [
        hit("binary_sensor.other"),
        hit("binary_sensor.door"),
        lamp,
        second,
        hit("binary_sensor.later"),
      ],
    }),
  );
  assert.deepEqual(uses, [
    hit("binary_sensor.door"),
    hit("sensor.room"),
    lamp,
    second,
  ]);
});
