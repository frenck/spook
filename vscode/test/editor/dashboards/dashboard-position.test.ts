import assert from "node:assert/strict";
import test from "node:test";

import { dashboardCursor } from "../../../src/editor/dashboards/dashboard-position.ts";

function inspect(source: string) {
  const offset = source.indexOf("|");
  const text = source.replace("|", "");
  const result = dashboardCursor(text, offset);
  if (!result) return;
  const { start, end, ...context } = result;
  return { ...context, replaced: text.slice(start, end) };
}

const view = "views:\n  - title: Kitchen\n    ";
const card = view + "cards:\n      - type: button\n        ";
const tap = card + "tap_action:\n          action: perform-action\n          ";

test("dashboard navigation and theme values span slashes, emoji and spaces", () => {
  for (const value of ["Ayu 👻", "'Ayu 👻'", '"Ayu 👻"']) {
    assert.deepEqual(
      inspect(
        view + "theme: " + value.replace("Ayu", "Ay|u") + " # comment\r\n",
      ),
      { kind: "theme", replaced: "Ayu 👻" },
    );
  }
  for (const key of [
    "tap_action",
    "icon_tap_action",
    "hold_action",
    "double_tap_action",
  ]) {
    assert.deepEqual(
      inspect(
        card +
          key +
          ":\n          action: navigate\n          navigation_path: '/main/|kitchen'",
      ),
      { kind: "navigation", replaced: "/main/kitchen" },
    );
  }
  assert.deepEqual(inspect(view + "subview: true\n    back_path: |"), {
    kind: "navigation",
    replaced: "",
  });
  assert.deepEqual(
    inspect(
      view + "cards:\n      - type: area\n        navigation_path: /foo|",
    ),
    { kind: "navigation", replaced: "/foo" },
  );
  assert.deepEqual(inspect(card + "theme: '' # |"), undefined);
  assert.deepEqual(inspect(card + "theme: | # note"), {
    kind: "theme",
    replaced: "",
  });
});

test("unfilled routes before comments and quoted routes retain the comment", () => {
  const prefix =
    card +
    "tap_action:\n          action: navigate\n          navigation_path: ";
  assert.deepEqual(inspect(prefix + "| # comment"), {
    kind: "navigation",
    replaced: "",
  });
  assert.deepEqual(inspect(prefix + "'|/main/view' # 'quoted'"), {
    kind: "navigation",
    replaced: "/main/view",
  });
});

test("card registry and entity values can appear inside nested layout slots", () => {
  assert.equal(
    inspect(view + "header:\n      card:\n        entity: |")?.kind,
    "entity",
  );
  assert.equal(
    inspect(card + "elements:\n          - entity: |")?.kind,
    "entity",
  );
  assert.equal(
    inspect(
      card +
        "icon_tap_action:\n          action: more-info\n          entity: |",
    )?.kind,
    "entity",
  );
  for (const key of ["area", "area_id", "device_id", "label_id", "floor_id"])
    assert.deepEqual(inspect(card + key + ": '|room'"), {
      kind: "registry",
      target: key.split("_")[0],
      replaced: "room",
    });
});

test("perform-action and call-service use the same schema and target readers", () => {
  for (const [type, service, data] of [
    ["perform-action", "perform_action", "data"],
    ["call-service", "service", "service_data"],
  ]) {
    const prefix = tap.replace("perform-action", type) + service + ": ";
    assert.deepEqual(inspect(prefix + "light.|"), {
      kind: "action",
      replaced: "light.",
    });
    const call = prefix + "light.turn_on\n          ";
    const fields = call + data + ":\n            ";
    assert.deepEqual(inspect(fields + "transition: 5\n            bri|"), {
      kind: "field",
      action: "light.turn_on",
      existing: ["transition"],
      replaced: "bri",
    });
    assert.deepEqual(inspect(fields + "brightness_pct: |"), {
      kind: "option",
      action: "light.turn_on",
      field: "brightness_pct",
      replaced: "",
    });
    assert.deepEqual(inspect(call + "target:\n            area_id: |"), {
      kind: "option",
      scope: "action",
      name: "light.turn_on",
      exclude: false,
      existing: [],
      field: "area_id",
      replaced: "",
    });
  }
});

test("ignore arbitrary custom settings, action payload lookalikes and comments", () => {
  for (const draft of [
    card +
      "settings:\n          tap_action:\n            action: perform-action\n            perform_action: |",
    card + "tap_action:\n          action: navigate\n          service: |",
    card + "theme: Test # co|mment",
    card + "content: >\n          theme: |",
    tap + "navigation_path: /main/|",
    tap +
      "perform_action: light.turn_on\n          data:\n            custom:\n              entity: |",
  ])
    assert.equal(inspect(draft), undefined, draft);
});

test("navigation in sidebar sections leaves the query, fragment and quotes intact", () => {
  const sidebar = `views:
  - type: sections
    sidebar:
      sections:
        - type: grid
          cards:
            - type: button
              tap_action:
                action: navigate
                navigation_path: `;
  for (const value of [
    "'/main/|kitchen?x=1#popup'",
    "/main/|kitchen#popup",
    '"/main/|kitchen?return=https://example.com"',
  ]) {
    assert.deepEqual(inspect(sidebar + value), {
      kind: "navigation",
      replaced: "/main/kitchen",
    });
  }
  assert.equal(inspect(sidebar + "/main?x=|1"), undefined);
  for (const text of [
    "strategy: {}\n" + sidebar,
    sidebar.replace("type: sections", "strategy: {}"),
    sidebar.replace("type: grid", "strategy: {}"),
    sidebar.replace("type: button", "type: custom:opaque"),
    sidebar.replace("type: button", "strategy: {}"),
  ]) {
    assert.equal(inspect(text + "/main/|"), undefined);
    assert.equal(inspect(text + "|"), undefined);
  }
});

test("complete dashboard visibility and conditional card entities inside logical groups", () => {
  for (const draft of [
    card +
      "visibility:\n          - condition: state\n            entity_id: 'light.h|all' # keep",
    view +
      "badges:\n      - type: entity\n        visibility:\n          - condition: numeric_state\n            entity: light.h|all",
    view +
      "cards:\n      - type: conditional\n        conditions:\n          - entity: light.h|all\n            state_not: unavailable",
    card +
      "visibility:\n          - condition: or\n            conditions:\n              - condition: not\n                conditions:\n                  - condition: state\n                    entity: light.h|all",
  ])
    assert.deepEqual(
      inspect(draft),
      { kind: "entity", replaced: "light.hall" },
      draft,
    );
  assert.deepEqual(
    inspect(
      card +
        "visibility:\n          - condition: state\n            entity_id: |",
    ),
    { kind: "entity", replaced: "" },
  );
});

test("ignore non-entity conditions, action data and opaque visibility settings", () => {
  const visibility =
    "visibility:\n          - condition: state\n            entity: |";
  for (const draft of [
    "strategy: {}\n" + card + visibility,
    card.replace("button", "custom:button") + visibility,
    card + visibility.replace("state", "user"),
    card + visibility.replace("visibility:", "conditions:"),
    card + visibility + "\n            entity_id: light.other",
    card + visibility.replace("entity:", "state:"),
    tap +
      "perform_action: light.turn_on\n          data:\n            visibility:\n              - condition: state\n                entity: |",
  ])
    assert.equal(inspect(draft), undefined, draft);
});

test("strategy dashboards and views never provide static field contexts", () => {
  for (const draft of [
    view + "theme: Dark|",
    view + "badges: [light.h|all]",
    card + "entity: light.h|all",
    card + "area_id: |",
    card + "theme: 'Dark |Theme'",
    tap + "perform_action: light.|",
    tap +
      "perform_action: light.turn_on\n          target:\n            entity_id: |",
  ]) {
    assert.ok(inspect(draft), draft);
    assert.equal(inspect("strategy: {type: demo}\n" + draft), undefined, draft);
    assert.equal(
      inspect(draft.replace("title: Kitchen", "strategy: {type: demo}")),
      undefined,
      draft,
    );
  }
  const adjacent =
    card.replace("title: Kitchen", "strategy: {type: demo}") +
    "entity: light.generated\n  - title: Hall\n    theme: Dark|";
  assert.deepEqual(inspect(adjacent), { kind: "theme", replaced: "Dark" });
});

test("theme completions stay in literal, unshared built-in slots", () => {
  for (const sample of [
    card.replace("button", "custom:private") + "theme: Blue|",
    card + "theme: !secret Blue|",
    card + "theme: &shared Blue|",
    card + 'theme: "{% if x %}Blue|{% endif %}"',
    card.replace("type: button", "<<: {type: button}") + "theme: Blue|",
    card + "theme: |# note",
  ])
    assert.equal(inspect(sample), undefined, sample);
  assert.deepEqual(inspect('views: [{theme: "Night |Sky"}]'), {
    kind: "theme",
    replaced: "Night Sky",
  });
});

test("visibility entity completion follows grid and sidebar sections only in static layouts", () => {
  const section =
    "sections:\n      - type: grid\n        visibility:\n          - condition: state\n            entity_id: light.h|all";
  for (const path of [
    section,
    "sidebar:\n      " + section.replaceAll("\n", "\n  "),
  ]) {
    assert.deepEqual(inspect(view + path), {
      kind: "entity",
      replaced: "light.hall",
    });
    for (const unsafe of [
      path.replace("grid", "custom:grid"),
      path.replace("sections:", "sections: &shared"),
      path.replace("visibility:", "visibility: !include"),
      path.replace("light.h", "&shared light.h"),
      path.replace("condition: state", "condition: !secret state"),
    ])
      assert.equal(inspect(view + unsafe), undefined, unsafe);
  }
});

test("numeric visibility thresholds accept scalar entity references and preserve quotes", () => {
  const base =
    card +
    "visibility:\n          - condition: numeric_state\n            entity: sensor.hall\n            ";
  for (const key of ["above", "below"]) {
    for (const value of ["|", "'input_number.h|igh'", '"sensor.|"', "sen|"]) {
      assert.deepEqual(inspect(base + key + ": " + value + " # keep"), {
        kind: "entity",
        replaced: value.replace(/[|"']/g, ""),
      });
    }
  }
  assert.deepEqual(
    inspect(
      view +
        "sections:\n      - type: grid\n        visibility: [{condition: numeric_state, entity: sensor.level, below: sensor.l|ow}]",
    ),
    { kind: "entity", replaced: "sensor.low" },
  );
  for (const value of [
    "1|2",
    "'1.|5'",
    "-1|e2",
    ".|5",
    "[sensor.|]",
    "!secret sensor.|",
    "&shared sensor.|",
    "'{{ sensor.| }}'",
  ])
    assert.equal(inspect(base + "above: " + value), undefined, value);
  for (const source of [
    base.replace("numeric_state", "state"),
    base.replace("button", "custom:tile"),
    base.replace("visibility:", "visibility: &shared"),
    "strategy: {}\n" + base,
  ])
    assert.equal(inspect(source + "below: sensor.|"), undefined);
});

test("zone suggestions stay inside explicit location targets", () => {
  const row =
    card + "visibility:\n          - condition: location\n            ";
  for (const payload of [
    "target: {entity_id: !secret z|}",
    "target: &shared {entity_id: z|}",
    "options: {entity_id: z|}",
    "locations: [home]\n            target: {entity_id: z|}",
  ])
    assert.equal(inspect(row + payload), undefined, payload);
});

test("custom cards and layouts cannot advertise built-in entity, registry or action slots", () => {
  for (const suffix of [
    "entity: light.h|all",
    "area_id: |",
    "entities: [sensor.|]",
    "cards:\n          - type: tile\n            entity: |",
    "tap_action:\n          action: more-info\n          entity: |",
    "tap_action:\n          action: perform-action\n          perform_action: light.|",
    "hold_action:\n          action: call-service\n          service: light.turn_on\n          service_data:\n            bri|",
    "double_tap_action:\n          action: perform-action\n          perform_action: light.turn_on\n          target:\n            area_id: |",
  ]) {
    const source = card + suffix;
    assert.ok(inspect(source), source);
    assert.equal(
      inspect(source.replace("button", "custom:button")),
      undefined,
      suffix,
    );
    assert.equal(
      inspect(source.replace("title: Kitchen", "type: custom:view")),
      undefined,
      suffix,
    );
  }
  for (const source of [
    view + "badges:\n      - type: custom:badge\n        entity: |",
    view +
      "sections:\n      - type: custom:grid\n        cards:\n          - type: tile\n            entity: |",
    view +
      "cards:\n      - type: &kind custom:widget\n      - type: *kind\n        entity: |",
    view +
      "cards:\n      - &widget {type: custom:widget}\n      - <<: *widget\n        entity: |",
  ])
    assert.equal(inspect(source), undefined, source);
});

test("markdown update entities and area exclusions follow real card slots", () => {
  const markdown = card.replace("button", "markdown") + "entity_id: ";
  assert.deepEqual(inspect(markdown + "'sensor.r|oom' # keep"), {
    kind: "entity",
    replaced: "sensor.room",
  });
  const area = card.replace("button", "area") + "exclude_entities: ";
  for (const field of [markdown, area]) {
    assert.deepEqual(
      inspect(field + "[light.hall, 'sensor.r|oom', switch.fan]"),
      {
        kind: "entity",
        replaced: "sensor.room",
        existing: ["light.hall", "switch.fan"],
      },
    );
    assert.deepEqual(
      inspect(field + "\n          - sensor.room\n          - |"),
      {
        kind: "entity",
        replaced: "",
        existing: ["sensor.room"],
      },
    );
    for (const text of [
      field + "!secret sensor.|",
      field + "&shared [sensor.|]",
      field + "[{entity: sensor.|}]",
      field + "'{{ sensor.| }}'",
      field.replace("type: ", "type: custom:") + "[sensor.|]",
      field.replace("cards:", "badges:") + "[sensor.|]",
    ])
      assert.equal(inspect(text), undefined, text);
  }
  assert.equal(inspect(area + "sensor.|"), undefined);
  assert.equal(inspect(card + "entity_id: sensor.|"), undefined);
  assert.equal(
    inspect(card + "cards: [{type: markdown, entity_id: sensor.|}]"),
    undefined,
  );
  assert.equal(
    inspect(
      card.replace("button", "grid") +
        "cards: [{type: markdown, entity_id: sensor.|}]",
    )?.kind,
    "entity",
  );
});

test("only direct scalar fields on supported cards constrain entity domains", () => {
  for (const [type, field, domain] of [
    ["picture", "image_entity", ["image", "person"]],
    ["thermostat", "entity", ["climate", "water_heater"]],
    ["sensor", "entity", ["counter", "input_number", "number", "sensor"]],
    ["light", "entity", "light"],
    ["alarm-panel", "entity", "alarm_control_panel"],
    ["media-control", "entity", "media_player"],
  ] as const) {
    const prefix = card.replace("button", type) + field + ": ";
    assert.deepEqual(inspect(prefix + "|"), {
      kind: "entity",
      domain,
      replaced: "",
    });
    assert.deepEqual(inspect(prefix + "'item.|name' # keep"), {
      kind: "entity",
      domain,
      replaced: "item.name",
    });
    for (const text of [
      prefix + "[item.|]",
      prefix + "!secret item.|",
      prefix + "&shared item.|",
      prefix.replace("type: ", "type: custom:") + "item.|",
    ])
      assert.equal(inspect(text), undefined, text);
  }
  assert.equal(inspect(card + "image_entity: |"), undefined);
  assert.deepEqual(inspect(view + "badges: [{type: sensor, entity: |}]"), {
    kind: "entity",
    replaced: "",
  });
  assert.deepEqual(
    inspect(card.replace("button", "history-graph") + "entities: [sensor.|]"),
    { kind: "entity", replaced: "sensor." },
  );
});

test("flow and quoted route keys replace just the path in a literal navigation slot", () => {
  const gesture = card + "tap_action: {action: navigate, 'navigation_path': ";
  for (const value of [
    "'/main/|kitchen?x=a,b#panel'",
    '"/main/|kitchen#panel"',
    "/main/|kitchen",
  ])
    assert.deepEqual(inspect(gesture + value + "} # keep"), {
      kind: "navigation",
      replaced: "/main/kitchen",
    });
  assert.deepEqual(inspect(gesture + "|}"), {
    kind: "navigation",
    replaced: "",
  });
  assert.deepEqual(
    inspect(
      'views: [{subview: true, "back_path": "/hôme/|office", title: Work}]',
    ),
    { kind: "navigation", replaced: "/hôme/office" },
  );
  for (const value of [
    "!secret |route",
    "&shared /main/|room",
    "[/main/|room]",
    "'/main/room?mode=|edit'",
    "'/main/{{ |room }}'",
    "'//host/|room'",
    "'https://host/|room'",
  ])
    assert.equal(inspect(gesture + value + "}"), undefined, value);
  assert.equal(
    inspect(gesture.replace("navigate", "none") + "/main/|room}"),
    undefined,
  );
});
