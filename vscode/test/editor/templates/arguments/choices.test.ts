import assert from "node:assert/strict";
import test from "node:test";
import { homeData } from "../../../../src/editor/home/home-data.ts";
import { argumentChoices } from "../../../../src/editor/templates/arguments/choices.ts";
import { jinjaPosition } from "../../../../src/editor/templates/template-position.ts";
import { templateHover } from "../../../../src/editor/templates/template-hover.ts";

function fixture() {
  const requests: string[] = [];
  const data = homeData(
    {
      async request<T>(type: string) {
        requests.push(type);
        switch (type) {
          case "spook/editor/target_registry":
            return {
              devices: [{ id: "d1", name: "Lamp", integrations: ["hue"] }],
              areas: [{ id: "office", name: "Jo's office" }],
              floors: [{ id: "down", name: "Downstairs" }],
              labels: [{ id: "garden", name: "Outdoor lights" }],
              entities: [],
            } as T;
          case "get_states":
            return [
              {
                entity_id: "select.mode",
                state: "Night",
                attributes: {
                  friendly_name: "Evening mode",
                  options: ["Night", "Jo's day"],
                },
              },
            ] as T;
          case "config_entries/get":
            return [
              {
                entry_id: "abc",
                domain: "zha",
                title: "Jo's Zigbee",
                data: "private",
              },
              { entry_id: "def", domain: "zha", title: "Second bridge" },
              { entry_id: "bad entry", domain: "private", title: "Ignored" },
            ] as T;
          case "spook/editor/template_functions":
            return [
              {
                kind: "function",
                name: "area_name",
                description: "Find the area.",
                parameters: [
                  { name: "lookup_value", kind: "both", required: true },
                ],
              },
            ] as T;
          default:
            throw Error(type);
        }
      },
    },
    ["template.functions", "target.registry"],
  );
  function source(raw: string) {
    const text = "sequence:\n  - stop: >-\n      " + raw.replace("⌖", "");
    const offset = text.length - (raw.length - raw.indexOf("⌖") - 1);
    return {
      text,
      start: 87,
      kind: "script" as const,
      current: () => true,
      data,
      offset,
    };
  }
  async function choices(raw: string) {
    const section = source(raw);
    const position = jinjaPosition(section.text, section.offset);
    assert.ok(position, raw);
    return argumentChoices(section, position);
  }
  return { requests, choices, source };
}
test("a helper's actual argument determines which IDs and names to insert", async () => {
  const { choices } = fixture();
  assert.deepEqual(
    (await choices("{{ area_name('⌖') }}")).map((item) => item.value),
    ["office", "d1", "select.mode"],
  );
  assert.deepEqual(
    (await choices("{{ area_id('⌖') }}")).map((item) => item.insert),
    ["Jo\\'s office", "d1", "select.mode"],
  );
  assert.deepEqual(
    (await choices("{{ label_id('⌖') }}")).map((item) => item.value),
    ["Outdoor lights"],
  );
  assert.deepEqual(
    (await choices("{{ floor_areas(floor_id_or_name='⌖') }}")).map(
      (item) => item.value,
    ),
    ["down"],
  );
  assert.deepEqual(
    await choices("{% set area_name = false %}{{ area_name('⌖') }}"),
    [],
  );
});
test("configuration entries are lazy, deduplicated and never include private entry data", async () => {
  const { choices, requests } = fixture();
  assert.deepEqual(requests, []);
  const options = await choices("{{ integration_entities('⌖') }}");
  assert.deepEqual(
    options.map((x) => x.value),
    ["zha", "Jo's Zigbee", "Second bridge", "hue"],
  );
  const entries = await choices("{{ config_entry_attr('⌖', 'state') }}");
  assert.deepEqual(
    entries.map((x) => x.value),
    ["abc", "def"],
  );
  assert.doesNotMatch(JSON.stringify(entries), /private/);
  assert.equal(
    requests.filter((name) => name === "config_entries/get").length,
    1,
  );
});
test("attribute and comparison arguments follow function, test and filter syntax", async () => {
  const { choices } = fixture();
  for (const expression of [
    "{{ state_attr('select.mode', '⌖') }}",
    "{{ 'select.mode' | state_attr('⌖') }}",
    "{{ 'select.mode' is is_state_attr('⌖', 'x') }}",
  ])
    assert.ok(
      (await choices(expression)).some((item) => item.value === "options"),
      expression,
    );
  assert.ok(
    (await choices("{{ is_state('select.mode','⌖') }}")).some(
      (item) => item.insert === "Jo\\'s day",
    ),
  );
  assert.ok(
    (await choices("{{ device_attr(device,attr_name='⌖') }}")).some(
      (item) => item.value === "manufacturer",
    ),
  );
  assert.deepEqual(
    await choices("{{ state_attr('select.mode',state='⌖') }}"),
    [],
  );
  assert.deepEqual(
    await choices("{{ is_device_attr(device,'name','⌖') }}"),
    [],
  );
});
test("hover matches the argument or helper, respects the current source, and preserves offsets", async () => {
  const { source } = fixture();
  for (const [raw, title] of [
    ["{{ area_name('off⌖ice') }}", "Jo's office"],
    ["{{ are⌖a_name('office') }}", "area_name(lookup_value)"],
  ]) {
    const section = source(raw);
    const hover = await templateHover(section, section.offset);
    assert.equal(hover?.card.title, title);
    assert.equal(
      section.text.slice(hover!.start, hover!.end),
      title.startsWith("area_name") ? "area_name" : "office",
    );
    assert.equal(
      await templateHover({ ...section, current: () => false }, section.offset),
      undefined,
    );
  }
});
