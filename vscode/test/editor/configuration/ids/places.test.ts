import assert from "node:assert/strict";
import test from "node:test";

import {
  idKeyAt,
  idPlaces,
  valuePlace,
} from "../../../../src/editor/configuration/ids/places.ts";
import { applyEdits } from "../../../../src/editor/yaml/spans.ts";
import { fakeDocument } from "../../../document.ts";

// The cursor is at ⌖, or around the text between two of them.
function marked(source: string) {
  const [before, ...rest] = source.split("⌖");
  const start = before.length;
  const end = rest.length > 1 ? start + rest[0].length : start;
  return { doc: fakeDocument(before + rest.join("")), start, end };
}

// The file after the command, or nothing when it left the file alone.
function generate(source: string, area?: string) {
  const { doc, start, end } = marked(source);
  const [place] = idPlaces(doc, [{ start, end }], area, () => "new");
  return place && applyEdits(doc.getText(), [place.edit]);
}

function belongs(source: string, area = "root") {
  const { doc, start } = marked(source);
  return !!valuePlace(doc, start, area, "new");
}

test("an ID belongs to what Home Assistant keeps by it", () => {
  for (const [source, area] of [
    ["- alias: Hall\n  id: ⌖", "automation"],
    ["alias: Hall\nid: ⌖", "automation"],
    ["automation hall:\n  - id: ⌖\n    use_blueprint: {path: a.yaml}", "root"],
    ["- name: Movie\n  id: ⌖", "scene"],
    ["homeassistant:\n  packages:\n    tv:\n      scene:\n        - id: ⌖"],
    ["person:\n  - name: Ada\n    id: ⌖"],
    ["template:\n  - unique_id: ⌖\n    sensor: []"],
    ["template:\n  - sensor:\n      - unique_id: ⌖"],
    ["- binary_sensor:\n    unique_id: '⌖' # hall", "template"],
    ["- use_blueprint: {path: a.yaml}\n  unique_id: ⌖", "template"],
    ["mqtt:\n  - sensor:\n      - unique_id: ⌖"],
    ["mqtt:\n  sensor:\n    unique_id: ⌖"],
    ["rest:\n  - resource: http://a.b\n    sensor:\n      - unique_id: ⌖"],
    ["command_line:\n  - switch:\n      unique_id: ⌖"],
    ["- platform: rest\n  unique_id: ⌖", "sensor"],
    // Spook does not know the fields of these, but the key says enough.
    ["utility_meter:\n  energy:\n    source: sensor.a\n    unique_id: ⌖"],
    ["powercalc:\n  sensors:\n    - unique_id: ⌖"],
    ["sensor:\n  - platform: powercalc\n    entities:\n      - unique_id: ⌖"],
  ] as [string, string?][])
    assert.ok(belongs(source, area), source);
});

test("an ID never goes where a name does", () => {
  for (const [source, area] of [
    ["- triggers:\n    - trigger: state\n      id: ⌖", "automation"],
    ["- conditions:\n    - condition: trigger\n      id: ⌖", "automation"],
    ["- actions:\n    - action: a.b\n      data:\n        id: ⌖", "automation"],
    [
      "- actions:\n    - action: a.b\n      data:\n        unique_id: ⌖",
      "automation",
    ],
    ["hall:\n  id: ⌖\n  sequence: []", "script"],
    ["- entities:\n    light.hall:\n      id: ⌖", "scene"],
    ["- triggers:\n    - trigger: sun\n      id: ⌖\n  sensor: []", "template"],
    ["- sensor:\n    - attributes:\n        unique_id: ⌖", "template"],
    ["- sensor:\n    - id: ⌖", "template"],
    // The address of a device.
    ["light:\n  - platform: enocean\n    id: ⌖"],
    ["qwikswitch:\n  sensors:\n    - id: ⌖"],
    ["rest:\n  - resource: http://a.b\n    unique_id: ⌖"],
    ["input_boolean:\n  hall:\n    unique_id: ⌖"],
    ["views:\n  - id: ⌖", "dashboard"],
    ["id: ⌖", "draft"],
    ["triggers:\n  - trigger: state\n    id: ⌖", "draft"],
  ] as [string, string?][]) {
    assert.ok(!belongs(source, area), source);
    assert.equal(generate(source, area ?? "root"), undefined, source);
  }
  // Text, a value that is there, or a key that is there twice.
  for (const source of [
    "- description: |\n    id: ⌖",
    "- # id: ⌖",
    "- id: ⌖\n    existing",
    "- id: !secret ⌖",
    "- id: &hall ⌖",
    "- id: ⌖\n  id: other",
  ])
    assert.ok(!belongs(source, "automation"), source);
  // The blueprint gives every automation made from it the same one.
  assert.ok(!belongs("blueprint: {}\nid: ⌖", undefined));
});

test("fill in an empty ID with its quotes, comment and line endings", () => {
  const area = "scene";
  assert.equal(generate("- id:⌖", area), "- id: new");
  assert.equal(generate("- id:   ⌖", area), "- id:   new");
  assert.equal(generate("- i⌖d: # hall\r\n", area), "- id: new # hall\r\n");
  assert.equal(generate("- id: '⌖' # hall", area), "- id: 'new' # hall");
  assert.equal(generate('- id: "⌖"', area), '- id: "new"');
  assert.equal(generate("- 'id': ⌖", area), "- 'id': new");
  assert.equal(generate("- {id: ⌖}", area), "- {id: new}");
  // From another line of the same scene too.
  assert.equal(generate("- na⌖me: a\n  id:", area), "- name: a\n  id: new");
});

test("give what has none an ID, as its first key", () => {
  assert.equal(
    generate(
      "automation hall:\r\n  - alias: H⌖all # keep\r\n    actions: []",
      "package",
    ),
    "automation hall:\r\n  - id: new\r\n    alias: Hall # keep\r\n    actions: []",
  );
  assert.equal(
    generate("- unique_id: room\n  sensor:\n    - name: Li⌖ght", "template"),
    "- unique_id: room\n  sensor:\n    - unique_id: new\n      name: Light",
  );
  assert.equal(
    generate("mqtt:\n  sensor:\n    state_⌖topic: a/b", "root"),
    "mqtt:\n  sensor:\n    unique_id: new\n    state_topic: a/b",
  );
});

test("an ID goes on the empty line of the cursor, unless that breaks something", () => {
  assert.equal(
    generate("- alias: Hall\n  ⌖\n- alias: Porch", "automation"),
    "- alias: Hall\n  id: new\n- alias: Porch",
  );
  assert.equal(generate("- ⌖", "automation"), "- id: new");
  assert.equal(
    generate("- alias: Hall\n- ⌖\n  mode: single", "automation"),
    "- alias: Hall\n- id: new\n  mode: single",
  );
  for (const source of [
    "- actions:\n    - delay: 1\n  ⌖\n    - delay: 2",
    // The dashes of a list can be right below its key.
    "- alias: Hall\n  actions:\n  ⌖\n  - delay: 1",
    "- alias: Hall\n  actions:\n  - delay: 1\n  ⌖\n  - delay: 2",
    "- description: |\n    a\n  ⌖\n\n    # b",
    // This one has an ID, and only the one above it has none.
    "- alias: Hall\n- ⌖\n  id: foo",
  ])
    assert.equal(generate(source, "automation"), undefined, source);
});

test("never change what is there, or what is used somewhere else too", () => {
  for (const [source, area] of [
    ["- alias: H⌖all\n  id: hall", "automation"],
    ["- alias: Hall\n  id: ha⌖ll", "automation"],
    // Everything that merges an anchor would get the same one.
    ["- &hall\n  alias: Hall\n  id: ⌖", "automation"],
    ["- &hall\n  alias: Hall\n  id: ⌖hall⌖", "automation"],
    ["- id:⌖ !secret room", "automation"],
    ["- id: !secret ⌖room⌖", "automation"],
    ["- id: 'existing value'⌖", "automation"],
    ["- id: null⌖", "automation"],
    ["- triggers:\n    - trigger: sun\n      'id': ⌖", "automation"],
    ["- triggers: [{trigger: sun, id: ⌖}]", "automation"],
    ["- triggers: [{trigger: sun, id: ⌖sunset⌖}]", "automation"],
    ["triggers:\n  - trigger: sun\n    id: ⌖", undefined],
    ["- alias: ⌖\n  id: hall", "automation"],
    ["- &hall\n  alias: H⌖all", "automation"],
    ["- <<: *hall\n  alias: H⌖all", "automation"],
    ["- {alias: H⌖all}", "automation"],
    ["- alias: Hall\n  actions:\n    - action: li⌖ght.turn_on", "automation"],
    ["hall:\n  al⌖ias: Hall\n  sequence: []", "script"],
    // An ID in front of every entity in the block would change all of them.
    ["- sen⌖sor:\n    - name: Hall\n      unique_id: hall", "template"],
    ["sensor:\n  - platform: powercalc\n    na⌖me: Hall", "root"],
    ["alias: H⌖all", "draft"],
  ] as [string, string?][])
    assert.equal(generate(source, area), undefined, source);
});

test("put an ID at the cursor where only the person knows what it is for", () => {
  assert.equal(generate("webhook_id: ⌖", "draft"), "webhook_id: new");
  assert.equal(generate("webhook_id:⌖", "draft"), "webhook_id: new");
  assert.equal(generate('webhook_id: "⌖"', "draft"), 'webhook_id: "new"');
  assert.equal(generate("unique_id: ⌖"), "unique_id: new");
  // Nothing says that these take a new ID.
  for (const source of ["[a, ⌖]", "- ⌖", "alias: ⌖", "area_id: ⌖"])
    assert.equal(generate(source), undefined, source);
});

test("replace a selection, except the name of a trigger", () => {
  assert.equal(generate("- id: ⌖hall⌖", "automation"), "- id: new");
  assert.equal(generate("webhook_id: ⌖hall⌖", "draft"), "webhook_id: new");
  assert.equal(
    generate("- triggers:\n    - id: ⌖motion⌖", "automation"),
    undefined,
  );
});

test("offer the key for an ID next to the other fields of an automation", () => {
  const keyAt = (source: string, area = "automation") => {
    const { doc, start } = marked(source);
    return idKeyAt(doc, start, area);
  };
  assert.equal(keyAt("- alias: Hall\n  ⌖"), "id");
  assert.equal(keyAt("- alias: Hall\n  i⌖\n- alias: Porch"), "id");
  assert.equal(keyAt("- ⌖"), "id");
  assert.equal(keyAt("- i⌖"), "id");
  assert.equal(keyAt("- id: old\n- ⌖"), "id");
  assert.equal(keyAt("automation:\n  - alias: Hall\n    ⌖", "root"), "id");
  for (const source of [
    "- alias: Hall\n  id: hall\n  ⌖",
    "- alias: Hall\n  triggers:\n    - trigger: sun\n      ⌖",
    "- alias: ⌖",
    "- alias: Hall\n- ⌖\n  id: foo",
    "- alias: Hall\n  actions:\n  ⌖\n  - delay: 1",
    "- &hall\n  alias: Hall\n  mode: single\n  ⌖",
  ])
    assert.equal(keyAt(source), undefined, source);
  assert.equal(keyAt("hall:\n  sequence: []\n  ⌖", "script"), undefined);
});

test("an ID that Home Assistant takes for a scene of its own platform", () => {
  assert.equal(
    generate(
      "- platform: homeassistant\n  states:\n    - na⌖me: Movie\n      entities: {}",
      "scene",
    ),
    "- platform: homeassistant\n  states:\n    - id: new\n      name: Movie\n      entities: {}",
  );
  assert.equal(generate("- plat⌖form: hue\n  name: a", "scene"), undefined);
});
