import assert from "node:assert/strict";
import test from "node:test";

import { homeData } from "../../../../src/editor/home/home-data.ts";
import { checkCapabilities } from "../../../../src/editor/validation/capabilities/check.ts";

function fixture(beforeRead?: () => void) {
  const requests: string[] = [];
  const data = homeData({
    async request<T>(type: string) {
      requests.push(type);
      if (type === "get_services")
        return {
          light: {
            turn_on: {
              target: { entity: [{ domain: "light" }] },
              fields: {
                effect: { filter: { supported_features: [4] } },
                brightness: {
                  filter: {
                    attribute: { supported_color_modes: ["brightness"] },
                  },
                },
              },
            },
          },
          select: {
            select_option: {
              target: { entity: { domain: "select" } },
              fields: { option: {} },
            },
          },
        } as T;
      assert.equal(type, "get_states");
      beforeRead?.();
      return [
        {
          entity_id: "select.movie",
          state: "Cinema",
          attributes: { options: ["Cinema", "Music"] },
        },
        {
          entity_id: "light.hall",
          state: "on",
          attributes: {
            supported_features: 0,
            supported_color_modes: ["onoff"],
          },
        },
        {
          entity_id: "light.rgb",
          state: "on",
          attributes: { supported_features: 4, effect_list: ["Rainbow"] },
        },
        {
          entity_id: "light.down",
          state: "unavailable",
          attributes: { supported_features: 0 },
        },
      ] as T;
    },
  });
  return { data, requests };
}

function section(
  id: string,
  fields: string,
  action = "light.turn_on",
  start = 0,
) {
  const text = `actions:
  - action: ${action}
    target:
      entity_id: ${id}
    data:
      ${fields}
`;
  return { text, start, end: start + text.length, kind: "automation" as const };
}

test("target errors take precedence over dependent field and option checks", async () => {
  const { data } = fixture();
  const part = section("[light.hall, 'select.movie']", "effect: Rainbo");
  const issues = await checkCapabilities([part], data, () => false);
  assert.deepEqual(
    issues.map((i) => [i.code, part.text.slice(i.start, i.end)]),
    [["action.target", "'select.movie'"]],
  );
});

test("only warn on complete evidence and keep color conversions available", async () => {
  const { data } = fixture();
  const part = section("light.hall", "effect: Rainbo\n      brightness: 0");
  const issues = await checkCapabilities([part], data, () => false);
  assert.deepEqual(
    issues.map((i) => [i.code, part.text.slice(i.start, i.end)]),
    [["action.feature", "effect"]],
  );
  for (const id of [
    "light.down",
    "light.unknown",
    "[light.hall, light.down]",
    "[light.hall, light.rgb]",
    "[light.hall, light.missing]",
  ]) {
    assert.deepEqual(
      await checkCapabilities(
        [section(id, "effect: Rainbo")],
        data,
        () => false,
      ),
      [],
      id,
    );
  }
});

test("diagnose quoted options at absolute file offsets and share lookups", async () => {
  const { data, requests } = fixture();
  const part = section(
    "select.movie",
    "option: 'Cinma'",
    "select.select_option",
    44,
  );
  const seen: string[] = [];
  const issues = await checkCapabilities(
    [part, section("light.rgb", "effect: Rainbow")],
    data,
    () => false,
    (entities) => seen.push(...entities.map((e) => e.id)),
  );
  assert.deepEqual(seen, ["select.movie", "light.rgb"]);
  assert.deepEqual(requests, ["get_services", "get_states"]);
  assert.deepEqual(
    issues.map((i) => [
      i.code,
      part.text.slice(i.start - 44, i.end - 44),
      i.replacements,
    ]),
    [["action.option", "'Cinma'", ["'Cinema'"]]],
  );
});

test("skip indirect targets, avoid stale results and do not send local IDs", async () => {
  let stale = false;
  const { data, requests } = fixture(() => {
    stale = true;
  });
  const part = section("light.hall", "effect: Rainbo");
  assert.deepEqual(
    await checkCapabilities(
      [{ ...part, text: part.text.replace("entity_id", "area_id") }],
      data,
      () => false,
    ),
    [],
  );
  assert.deepEqual(requests, []);
  assert.deepEqual(
    await checkCapabilities(
      [part],
      data,
      () => stale,
      () => assert.fail(),
    ),
    [],
  );
  assert.ok(stale);
});

function numbers(onRead?: () => void) {
  const reading = (
    id: string,
    min: number,
    max: number,
    unit = "°C",
    state = "2",
  ) => ({
    entity_id: id,
    state,
    attributes: { min, max, step: 0.5, unit_of_measurement: unit },
  });
  return homeData({
    async request<T>(type: string) {
      if (type === "get_services")
        return {
          number: {
            set_value: {
              target: { entity: { domain: "number" } },
              fields: { value: { selector: { text: null } } },
            },
          },
          input_number: {
            set_value: {
              target: { entity: { domain: "input_number" } },
              fields: {
                value: {
                  // What Home Assistant sends, although JavaScript rounds it.
                  // eslint-disable-next-line no-loss-of-precision
                  selector: { number: { min: 0, max: 9223372036854775807 } },
                },
              },
            },
          },
        } as T;
      assert.equal(type, "get_states");
      onRead?.();
      return [
        reading("number.room", -10, 10),
        reading("input_number.room", -10, 10),
        reading("input_number.other", 0, 5),
        reading("input_number.far", 20, 40),
        reading("input_number.units", 0, 5, "°F"),
        reading("input_number.off", 0, 5, "°C", "unavailable"),
        reading("input_number.duplicate", 0, 5),
        reading("input_number.duplicate", 0, 90),
        {
          entity_id: "input_number.missing",
          state: "0",
          attributes: { min: 0 },
        },
      ] as T;
    },
  });
}

test("set_value warns at literal ranges using the selected entities' inclusive bounds", async () => {
  const data = numbers();
  for (const [id, action, raw, bounds] of [
    ["number.room", "number.set_value", "-10.1", "-10 to 10 °C"],
    ["input_number.room", "input_number.set_value", "'10.5'", "-10 to 10 °C"],
    [
      "[input_number.room, input_number.other]",
      "input_number.set_value",
      "6",
      "0 to 5 °C",
    ],
  ]) {
    const part = section(id, "value: " + raw, action, 17);
    const issues = await checkCapabilities([part], data, () => false);
    assert.equal(issues.length, 1, raw);
    const [issue] = issues;
    assert.equal(issue.code, "action.range");
    assert.ok(issue.message.includes(bounds));
    assert.deepEqual(issue.replacements, []);
    assert.equal(
      part.text.slice(issue.start - part.start, issue.end - part.start),
      raw,
    );
  }
});

test("omit ranges for unverified targets, ambiguous YAML and valid values between steps", async () => {
  const data = numbers();
  const part = (id: string, raw: string) =>
    section(id, "value: " + raw, "input_number.set_value");
  for (const raw of [
    "-10",
    "10",
    "0.1",
    "-1.25",
    "'{{ 50 }}'",
    "!secret high",
    "true",
    "null",
    "[999]",
    "0123",
    "0xff",
    "12:30",
    "'50 °C'",
    ".inf",
    "1e999",
    "&anchor 999",
  ]) {
    assert.deepEqual(
      await checkCapabilities(
        [part("input_number.room", raw)],
        data,
        () => false,
      ),
      [],
      raw,
    );
  }
  for (const other of [
    "far",
    "units",
    "off",
    "duplicate",
    "missing",
    "absent",
  ]) {
    assert.deepEqual(
      await checkCapabilities(
        [part("[input_number.room, input_number." + other + "]", "999")],
        data,
        () => false,
      ),
      [],
      other,
    );
  }
  let stale = false;
  assert.deepEqual(
    await checkCapabilities(
      [part("input_number.room", "999")],
      numbers(() => {
        stale = true;
      }),
      () => stale,
      () => assert.fail(),
    ),
    [],
  );
});
