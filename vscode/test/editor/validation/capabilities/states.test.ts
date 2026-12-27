import assert from "node:assert/strict";
import test from "node:test";

import { homeData } from "../../../../src/editor/home/home-data.ts";
import { checkCapabilities } from "../../../../src/editor/validation/capabilities/check.ts";

function fixture() {
  return homeData({
    async request<T>(type: string) {
      if (type === "get_services")
        return {
          light: {
            turn_on: { target: { entity: [{ domain: "light" }] }, fields: {} },
          },
        } as T;
      assert.equal(type, "get_states");
      return [
        { entity_id: "light.hall", state: "on", attributes: {} },
        { entity_id: "light.down", state: "unavailable", attributes: {} },
      ] as T;
    },
  });
}

function condition(lines: string[]) {
  const text = [
    "conditions:",
    "  - condition: state",
    ...lines.map((line) => "    " + line),
    "",
  ].join("\n");
  return { text, start: 0, end: text.length, kind: "automation" as const };
}

test("warn on misspelled or miscased literal states of light.hall", async () => {
  const data = fixture();
  for (const [raw, replacement] of [
    ["onn", '"on"'],
    ["'On'", "'on'"],
  ]) {
    const part = condition(["entity_id: light.hall", `state: ${raw}`]);
    const issues = await checkCapabilities([part], data, () => false);
    assert.deepEqual(
      issues.map((i) => [
        i.code,
        part.text.slice(i.start, i.end),
        i.replacements,
      ]),
      [["condition.state", raw, [replacement]]],
      raw,
    );
  }
});

test("skip attributes, templates, multiple targets, anchors, unknown entities, unavailable entities and unknown literals", async () => {
  const data = fixture();
  for (const lines of [
    ["entity_id: light.hall", "attribute: brightness", "state: onn"],
    ["entity_id: light.hall", "state: '{{ \"onn\" }}'"],
    ["entity_id: [light.hall, light.down]", "state: onn"],
    ["entity_id: light.hall", "state: &state onn"],
    ["entity_id: light.missing", "state: onn"],
    ["entity_id: light.down", "state: onn"],
    ["entity_id: light.hall", "state: dimmed"],
  ]) {
    assert.deepEqual(
      await checkCapabilities([condition(lines)], data, () => false),
      [],
      lines.join(" | "),
    );
  }
});

test("nested choices use complete advertised states and preserve list offsets", async () => {
  const data = homeData({
    async request<T>(type: string) {
      assert.equal(type, "get_states");
      return [
        {
          entity_id: "select.movie",
          state: "Cinema",
          attributes: { options: ["Cinema", "Music"] },
        },
      ] as T;
    },
  });
  for (const [input, count] of [
    ["['Cinmea', Music]", 1],
    ["['Cinmea', Cinema]", 0],
    ["['Cinmea', '{{ other }}']", 0],
  ] as const) {
    const text = `sequence: [{if: [{condition: state, entity_id: select.movie, state: ${input}}], then: []}]`;
    const issues = await checkCapabilities(
      [{ kind: "script", text, start: 50, end: 50 + text.length }],
      data,
      () => false,
    );
    assert.equal(issues.length, count);
    if (count) {
      assert.equal(
        text.slice(issues[0].start - 50, issues[0].end - 50),
        "'Cinmea'",
      );
      assert.deepEqual(issues[0].replacements, ["'Cinema'"]);
    }
  }
});
