import assert from "node:assert/strict";
import test from "node:test";

import { entityReferenceAt } from "../../../../src/editor/navigation/entities/reference.ts";

test("follow literal reads and YAML targets in included files and packages", () => {
  const text = String.raw`# 👻
template lights:
  - triggers:
      - trigger: state
        entity_id: ['sensor.one', sensor.two]
    sensor:
      - state: '{{ states(''sensor.three'') }}'
        availability: "{{ is_state(\"sensor.four\", \"sensor.wrong\") }}"
        attributes:
          extra: >-
            {{ states.sensor.five.state }}
entity: "sensor.six"
entity_id: sensor.seven, sensor.eight`.replaceAll("\n", "\r\n");
  for (const match of text.matchAll(/sensor\.\w+/g)) {
    const id = match[0] === "sensor.wrong" ? undefined : match[0];
    assert.equal(entityReferenceAt(text, match.index), id);
    assert.equal(entityReferenceAt(text, match.index + match[0].length), id);
  }
});

test("do not follow declarations, unrelated values, secret names or dynamic expressions", () => {
  for (const text of [
    "# entity: sensor.other",
    "sensor.other: {}",
    "default_entity_id: sensor.other",
    "name: sensor.other",
    "entity_id: !secret sensor.other",
    "entity: !input sensor.other",
    "entity_id: sensor.other, {{ dynamic }}",
    "entity_id: sensor.other_{{ dynamic }}",
    "entity: sensor.other\nbad: [",
    `state: "{{ 'sensor.other' }}"`,
    `state: "{{ states('sensor.other' ~ suffix) }}"`,
    `state: "{# {{ states('sensor.other') }} #}"`,
    "state: |\n  entity: sensor.other",
  ])
    assert.equal(
      entityReferenceAt(text, text.indexOf("sensor.other") + 2),
      undefined,
      text,
    );
});

test("retain the managed target rules for each document kind", () => {
  const text = `actions:
  - action: light.turn_on
    target: {entity_id: sensor.one}
    data: {message: sensor.two}
  - variables:
      state: "{{ states('sensor.three') }}"
`;
  for (const kind of ["automation", "script"] as const) {
    const source =
      kind === "script" ? text.replace("actions:", "sequence:") : text;
    for (const id of ["sensor.one", "sensor.three"])
      assert.equal(entityReferenceAt(source, source.indexOf(id), kind), id);
    for (const id of ["light.turn_on", "sensor.two"])
      assert.equal(
        entityReferenceAt(source, source.indexOf(id), kind),
        undefined,
      );
  }
  const dashboard =
    "views: [{cards: [{type: tile, entity: sensor.one}, {type: 'custom:tile', entity: sensor.two}]}]";
  assert.equal(
    entityReferenceAt(dashboard, dashboard.indexOf("sensor.one"), "dashboard"),
    "sensor.one",
  );
  assert.equal(
    entityReferenceAt(dashboard, dashboard.indexOf("sensor.two"), "dashboard"),
    undefined,
  );
});
