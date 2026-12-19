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
